#include "lwip/tcp.h"

#include <stdio.h>

#include "lwip/err.h"
#include "lwip/priv/tcp_priv.h"
#include "handles.h"
#include "ip_address.h"
#include "macros.h"

extern void accept_tcp_connection(handle_t listener, handle_t conn);
extern void connected_tcp_connection(handle_t conn);
extern void closed_tcp_connection(handle_t conn);
extern void failed_tcp_connection(handle_t conn, int err);
extern void receive_tcp_chunk(handle_t conn, const uint8_t *chunk, uint16_t length);
extern void sent_tcp_chunk(handle_t conn, uint16_t length);

// lwIP frees a connection's PCB by itself (a reset, a timeout, the end of a
// close) and gives the same memory to the next one, so the host never holds a
// PCB. It holds a handle, which the PCB carries as its callback argument. A
// handle whose connection is gone finds nothing.
static struct tcp_pcb *find_connection(handle_t handle) {
  struct tcp_pcb *pcb;

  if (handle <= 0) {
    return NULL;
  }

  for (pcb = tcp_active_pcbs; pcb != NULL; pcb = pcb->next) {
    if (handle_of(pcb->callback_arg) == handle) {
      return pcb;
    }
  }

  return NULL;
}

static int handle_in_use(handle_t handle) {
  struct tcp_pcb_listen *listener;

  if (find_connection(handle) != NULL) {
    return 1;
  }

  for (listener = tcp_listen_pcbs.listen_pcbs; listener != NULL; listener = listener->next) {
    if (handle_of(listener->callback_arg) == handle) {
      return 1;
    }
  }

  return 0;
}

static handle_t next_handle(void) {
  static handle_t last = 0;

  do {
    last = last == HANDLE_MAX ? 1 : last + 1;
  } while (handle_in_use(last));

  return last;
}

EXPORT("update_tcp_receive_buffer")
void update_tcp_receive_buffer(handle_t handle, uint16_t length) {
  struct tcp_pcb *conn = find_connection(handle);

  if (conn != NULL) {
    tcp_recved(conn, length);
  }
}

// How many of the bytes were taken. The host sends the others again.
EXPORT("send_tcp_chunk")
uint32_t send_tcp_chunk(handle_t handle, const uint8_t *chunk, uint32_t length) {
  struct tcp_pcb *conn = find_connection(handle);

  if (conn == NULL) {
    return 0;
  }

  uint16_t available_space = tcp_sndbuf(conn);

  if (available_space == 0) {
    return 0;
  }

  uint16_t bytes_to_send = length < available_space ? length : available_space;

  err_t result = tcp_write(conn, chunk, bytes_to_send, TCP_WRITE_FLAG_COPY);
  if (result != ERR_OK) {
    return 0;
  }

  // Send them at once. Should that fail (no route or memory at this moment),
  // they are taken all the same: they stay queued, and lwIP's timer tries again,
  // as often as when the other end does not answer.
  tcp_output(conn);

  return bytes_to_send;
}

EXPORT("close_tcp_connection")
err_t close_tcp_connection(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  return conn != NULL ? tcp_close(conn) : ERR_CLSD;
}

// The host hears of it as of any other connection that failed
EXPORT("abort_tcp_connection")
void abort_tcp_connection(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  if (conn != NULL) {
    tcp_abort(conn);
  }
}

EXPORT("shutdown_tcp_connection_write")
err_t shutdown_tcp_connection_write(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  return conn != NULL ? tcp_shutdown(conn, 0, 1) : ERR_CLSD;
}

// Callback for when data is received
err_t recv_tcp_callback(void *arg, struct tcp_pcb *conn, struct pbuf *p, err_t err) {
  // TODO: review this logic (should we half-close?)
  if (p == NULL) {
    closed_tcp_connection(handle_of(arg));
    return ERR_OK;
  }

  // Segments that came too early are joined to the one that was missing
  for (struct pbuf *part = p; part != NULL; part = part->next) {
    if (part->len > 0) {
      receive_tcp_chunk(handle_of(arg), part->payload, part->len);
    }
  }
  pbuf_free(p);

  return ERR_OK;
}

// Callback for when sent data is acknowledged and new buffer space is available
err_t sent_callback(void *arg, struct tcp_pcb *conn, uint16_t len) {
  sent_tcp_chunk(handle_of(arg), len);
  return ERR_OK;
}

// Callback for when lwIP has given a connection up: it was refused or reset, or
// the other end stopped answering. Its PCB is freed around this call.
void err_callback(void *arg, err_t err) {
  failed_tcp_connection(handle_of(arg), err);
}

// Callback for when a new connection is accepted
err_t accept_callback(void *arg, struct tcp_pcb *conn, err_t err) {
  if (err != ERR_OK || conn == NULL) {
    return ERR_VAL;
  }

  // Until now it carried its listener's handle
  handle_t handle = next_handle();
  tcp_arg(conn, handle_arg(handle));
  tcp_err(conn, err_callback);

  accept_tcp_connection(handle_of(arg), handle);

  // Set a receive callback to handle incoming data
  tcp_recv(conn, recv_tcp_callback);

  // Set a sent callback to handle outgoing data acknowledgements
  tcp_sent(conn, sent_callback);

  return ERR_OK;
}

// Whether a listener already has this port on this address. lwIP itself no
// longer asks, for a port that may be used again.
static int listener_in_the_way(const ip_addr_t *address, uint16_t port) {
  struct tcp_pcb_listen *listener;

  for (listener = tcp_listen_pcbs.listen_pcbs; listener != NULL; listener = listener->next) {
    if (listener->local_port == port &&
        IP_IS_V6(address) == IP_IS_V6_VAL(listener->local_ip) &&
        (ip_addr_isany(address) || ip_addr_isany(&listener->local_ip) ||
         ip_addr_eq(address, &listener->local_ip))) {
      return 1;
    }
  }

  return 0;
}

EXPORT("create_tcp_listener")
handle_t create_tcp_listener(uint8_t family, const uint8_t *host, int port) {
  ip_addr_t host_address;
  const ip_addr_t *address = host ? &host_address : IP_ANY_TYPE;

  if (host && tcpip_ip_addr_from_bytes(family, host, &host_address) != ERR_OK) {
    return 0;
  }
  if (listener_in_the_way(address, port)) {
    return 0;
  }

  struct tcp_pcb *bound = tcp_new_ip_type(
      host ? (family == TCPIP_AF_IPV6 ? IPADDR_TYPE_V6 : IPADDR_TYPE_V4)
           : IPADDR_TYPE_ANY);
  if (bound == NULL) {
    return 0;
  }

  // Connections of an earlier listener may still use the port. They have this
  // option from it, and between two that have it lwIP allows that.
  ip_set_option(bound, SOF_REUSEADDR);

  // Listening takes another, smaller PCB, and frees this one if there is one
  struct tcp_pcb *listener = NULL;
  if (tcp_bind(bound, address, port) == ERR_OK) {
    listener = tcp_listen(bound);
  }
  if (listener == NULL) {
    tcp_close(bound);
    return 0;
  }

  // Store the listener's handle for access in the callback
  handle_t handle = next_handle();
  tcp_arg(listener, handle_arg(handle));
  tcp_accept(listener, accept_callback);

  return handle;
}

// Its connections stay. One that is still being made is reset by lwIP.
EXPORT("close_tcp_listener")
void close_tcp_listener(handle_t handle) {
  struct tcp_pcb_listen *listener;

  for (listener = tcp_listen_pcbs.listen_pcbs; listener != NULL; listener = listener->next) {
    if (handle_of(listener->callback_arg) == handle) {
      tcp_close((struct tcp_pcb *)listener);
      return;
    }
  }
}

err_t connected_callback(void *arg, struct tcp_pcb *conn, err_t err) {
  connected_tcp_connection(handle_of(arg));

  // Set a receive callback to handle incoming data
  tcp_recv(conn, recv_tcp_callback);

  // Set a sent callback to handle outgoing data acknowledgements
  tcp_sent(conn, sent_callback);

  return ERR_OK;
}

// The new connection's handle, or lwIP's error
EXPORT("create_tcp_connection")
handle_t create_tcp_connection(uint8_t family, const uint8_t *host, int port,
                               struct netif *netif) {
  struct tcp_pcb *conn = tcp_new_ip_type(
      family == TCPIP_AF_IPV6 ? IPADDR_TYPE_V6 : IPADDR_TYPE_V4);

  if (conn == NULL) {
    return ERR_MEM;
  }

  ip_addr_t ipaddr;
  if (tcpip_ip_addr_from_bytes(family, host, &ipaddr) != ERR_OK) {
    tcp_close(conn);
    return ERR_VAL;
  }

  if (netif != NULL) {
    tcp_bind_netif(conn, netif);
  }

  handle_t handle = next_handle();
  tcp_arg(conn, handle_arg(handle));
  tcp_err(conn, err_callback);

  err_t err = tcp_connect(conn, &ipaddr, port, connected_callback);

  if (err != ERR_OK) {
    tcp_close(conn);
    return err;
  }

  return handle;
}

EXPORT("get_tcp_local_address_family")
uint8_t get_tcp_local_address_family(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  return conn != NULL ? tcpip_ip_addr_family(&conn->local_ip) : 0;
}

EXPORT("get_tcp_local_address")
const uint8_t *get_tcp_local_address(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  return conn != NULL ? tcpip_ip_addr_bytes(&conn->local_ip) : NULL;
}

EXPORT("get_tcp_local_port")
uint16_t get_tcp_local_port(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  return conn != NULL ? conn->local_port : 0;
}

EXPORT("get_tcp_remote_address_family")
uint8_t get_tcp_remote_address_family(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  return conn != NULL ? tcpip_ip_addr_family(&conn->remote_ip) : 0;
}

EXPORT("get_tcp_remote_address")
const uint8_t *get_tcp_remote_address(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  return conn != NULL ? tcpip_ip_addr_bytes(&conn->remote_ip) : NULL;
}

EXPORT("get_tcp_remote_port")
uint16_t get_tcp_remote_port(handle_t handle) {
  struct tcp_pcb *conn = find_connection(handle);

  return conn != NULL ? conn->remote_port : 0;
}
