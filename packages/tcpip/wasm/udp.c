#include "lwip/udp.h"

#include <stdbool.h>
#include <stdio.h>

#include "lwip/err.h"
#include "lwip/netif.h"
#include "handles.h"
#include "ip_address.h"
#include "macros.h"
#include "packet.h"

extern void receive_udp_datagram(handle_t socket,
                                 uint8_t remote_family, const uint8_t *remote_addr, uint16_t remote_port,
                                 uint8_t local_family, const uint8_t *local_addr, uint16_t local_port,
                                 const uint8_t *datagram, uint16_t length);

void recv_udp_callback(void *arg, struct udp_pcb *socket, struct pbuf *p, const ip_addr_t *addr, uint16_t port);

// As for TCP (tcp.c): the host holds a handle, which the PCB carries as the
// argument of its receive callback, never the PCB itself.
static struct udp_pcb *find_socket(handle_t handle) {
  struct udp_pcb *pcb;

  if (handle <= 0) {
    return NULL;
  }

  for (pcb = udp_pcbs; pcb != NULL; pcb = pcb->next) {
    if (pcb->recv == recv_udp_callback && handle_of(pcb->recv_arg) == handle) {
      return pcb;
    }
  }

  return NULL;
}

static handle_t next_handle(void) {
  static handle_t last = 0;

  do {
    last = last == HANDLE_MAX ? 1 : last + 1;
  } while (find_socket(last) != NULL);

  return last;
}

EXPORT("send_udp_datagram")
err_t send_udp_datagram(handle_t handle, uint8_t family, const uint8_t *addr, uint16_t port, uint8_t *datagram, uint16_t length) {
  struct udp_pcb *socket = find_socket(handle);
  if (socket == NULL) return ERR_CLSD;

  ip_addr_t ipaddr;
  err_t parsed = tcpip_ip_addr_from_bytes(family, addr, &ipaddr);
  if (parsed != ERR_OK) return parsed;

  err_t code = ERR_OK;

  // If the destination IP is the limited broadcast address (255.255.255.255),
  // send on all interfaces that are up, support ARP, and have the broadcast flag set
  if (IP_IS_V4(&ipaddr) && ip_addr_get_ip4_u32(&ipaddr) == PP_HTONL(IPADDR_BROADCAST)) {
    struct netif *netif;

    NETIF_FOREACH(netif) {
      if (netif_is_up(netif) && netif_is_flag_set(netif, NETIF_FLAG_ETHARP) && netif_is_flag_set(netif, NETIF_FLAG_BROADCAST)) {
        struct pbuf *p = pbuf_alloc(PBUF_TRANSPORT, length, PBUF_RAM);
        if (p == NULL) {
          return ERR_MEM;
        }
        pbuf_take(p, datagram, length);
        udp_sendto_if(socket, p, IP_ADDR_BROADCAST, port, netif);
        pbuf_free(p);
      }
    }

    return ERR_OK;
  }
  // Otherwise, send to the specified IP address using lwIP's automatic routing
  else {
    struct pbuf *p = pbuf_alloc(PBUF_TRANSPORT, length, PBUF_RAM);
    if (p == NULL) {
      return ERR_MEM;
    }
    pbuf_take(p, datagram, length);
    code = udp_sendto(socket, p, &ipaddr, port);
    pbuf_free(p);
    return code;
  }
}

EXPORT("close_udp_socket")
void close_udp_socket(handle_t handle) {
  struct udp_pcb *socket = find_socket(handle);

  if (socket != NULL) {
    udp_remove(socket);
  }
}

// Callback for when data is received
void recv_udp_callback(void *arg, struct udp_pcb *socket, struct pbuf *p, const ip_addr_t *addr, uint16_t port) {
  const ip_addr_t *local_addr;
  if (p == NULL) {
    return;
  }

  struct pbuf *whole = whole_packet(p);
  pbuf_free(p);
  if (whole == NULL) {
    return;
  }

  local_addr = ip_addr_isany(&socket->local_ip) ? ip_current_dest_addr() : &socket->local_ip;
  receive_udp_datagram(handle_of(arg), tcpip_ip_addr_family(addr),
                       tcpip_ip_addr_bytes(addr), port,
                       tcpip_ip_addr_family(local_addr),
                       tcpip_ip_addr_bytes(local_addr), socket->local_port,
                       whole->payload, whole->len);
  pbuf_free(whole);
}

EXPORT("open_udp_socket")
handle_t open_udp_socket(uint8_t family, const uint8_t *host, int port) {
  struct udp_pcb *socket = udp_new_ip_type(host ?
      (family == TCPIP_AF_IPV6 ? IPADDR_TYPE_V6 : IPADDR_TYPE_V4) :
      IPADDR_TYPE_ANY);

  if (socket == NULL) {
    return 0;
  }

  ip_set_option(socket, SOF_BROADCAST);

  ip_addr_t ipaddr;
  if (host != NULL) {
    if (tcpip_ip_addr_from_bytes(family, host, &ipaddr) != ERR_OK) {
      udp_remove(socket);
      return 0;
    }
  } else {
    ip_addr_set_ipaddr(&ipaddr, IP_ANY_TYPE);
  }

  err_t err;
  err = udp_bind(socket, &ipaddr, port);
  if (err != ERR_OK) {
    udp_remove(socket);
    return 0;
  }

  handle_t handle = next_handle();
  udp_recv(socket, recv_udp_callback, handle_arg(handle));
  return handle;
}

EXPORT("get_udp_local_address_family")
uint8_t get_udp_local_address_family(handle_t handle) {
  struct udp_pcb *socket = find_socket(handle);

  return socket != NULL ? tcpip_ip_addr_family(&socket->local_ip) : 0;
}

EXPORT("get_udp_local_address")
const uint8_t *get_udp_local_address(handle_t handle) {
  struct udp_pcb *socket = find_socket(handle);

  return socket != NULL ? tcpip_ip_addr_bytes(&socket->local_ip) : NULL;
}

EXPORT("get_udp_local_port")
uint16_t get_udp_local_port(handle_t handle) {
  struct udp_pcb *socket = find_socket(handle);

  return socket != NULL ? socket->local_port : 0;
}
