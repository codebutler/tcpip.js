#ifndef LWIPOPTS_H
#define LWIPOPTS_H

// System and threading options
#define NO_SYS 1                                                  // We are bare-metal/single-threaded
#define SYS_LIGHTWEIGHT_PROT 0                                    // Disable thread protection (assumes NO_SYS=0)
#define LWIP_SOCKET 0                                             // Disable socket API (assumes NO_SYS=0)
#define LWIP_NETCONN 0                                            // Disable Netconn API (assumes NO_SYS=0)
#define LWIP_NETIF_API 0                                          // Disable network interface API (assumes NO_SYS=0)
#define LWIP_NUM_NETIF_CLIENT_DATA 1                              // Number of client data entries in struct netif (required for bridgeif)
// +2: bridgeif FDB aging + router-advertisement sender.
#define MEMP_NUM_SYS_TIMEOUT (LWIP_NUM_SYS_TIMEOUT_INTERNAL + 2)

// Random numbers. Local ports start at one of them: a stack that is made anew
// has the addresses of the one before it, and the other end may still hold that
// one's connections. A new connection with the same two ends is not answered.
#define LWIP_RAND() tcpip_random()
unsigned int tcpip_random(void);

// Constants used for calculations
#define TCP_HEADER_LEN 20  // Minimum length of a TCP header (in bytes)
#define IP_HEADER_LEN 20   // Minimum length of an IP header (in bytes)
#define ETH_HEADER_LEN 14  // Minimum length of an Ethernet header (in bytes)
#define TYPICAL_PACKET_SIZE (TCP_MSS + TCP_HEADER_LEN + IP_HEADER_LEN + ETH_HEADER_LEN)

// Memory options
#define MEM_LIBC_MALLOC 1                        // Use malloc/free from the C library (vs. custom memory pools)
#define PBUF_POOL_SIZE 16                        // Number of packet buffers in the pool
#define PBUF_POOL_BUFSIZE TYPICAL_PACKET_SIZE    // Size of each pbuf in the pool (in bytes)
// TCP segments, sent or received, that wait for the other end. There are as
// many as all connections can hold together, so that none can take another's:
// what a connection sends, its SYN or FIN, and what came in too early (68 KB).
#define MEMP_NUM_TCP_SEG (MEMP_NUM_TCP_PCB * (TCP_SND_QUEUELEN + 1 + TCP_OOSEQ_MAX_PBUFS))
#define MEMP_NUM_PBUF (4 * TCP_SND_QUEUELEN)     // Number of pbufs in the pool

// Application layer options
#define LWIP_RAW 1  // Enable raw protocol control blocks for ICMP ping

// Loopback options
#define LWIP_NETIF_LOOPBACK 1  // Enable loopback logic (applies to every interface)
#define LWIP_HAVE_LOOPIF 0     // Don't add a default loopback interface

// Ethernet options
#define LWIP_ARP 1  // Enable Address Resolution Protocol (ARP)

// Bridging options
// TODO: Change to 63 once this fix is merged:
// https://github.com/lwip-tcpip/lwip/pull/56
#define BRIDGEIF_MAX_PORTS 31  // Maximum number of ports in a bridge

// IP options
#define LWIP_IPV4 1              // Enable IPv4 support
#define IP_FORWARD 1             // Enable IP forwarding
#define LWIP_IPV6 1              // Enable IPv6 (pc dual-stack)
#define LWIP_IPV6_FORWARD 1      // Forward IPv6 across network interfaces
#define LWIP_IPV6_NUM_ADDRESSES 8
#define LWIP_IPV6_AUTOCONFIG 1
#define LWIP_IPV6_MLD 1
#define MLD6_TMR_ON_DEMAND 1     // MLD timer only while a report is pending (idle stacks sleep)
#define LWIP_IPV6_FRAG 1
#define LWIP_IPV6_REASS 1
#define LWIP_ICMP6 1
#define LWIP_ND6_QUEUEING 1
// Application-configured longest-prefix routing table (see wasm/routes.c).
#define LWIP_HOOK_IP4_ROUTE_SRC(src, dest) tcpip_ip4_route(src, dest)
#define LWIP_HOOK_IP6_ROUTE(src, dest) tcpip_ip6_route(src, dest)
// Peek for Router Solicitations so the bridge can answer with an RA.
#define LWIP_HOOK_IP6_INPUT(p, inp) tcpip_ip6_input_hook(p, inp)
struct netif;
struct ip4_addr;
struct ip6_addr;
struct pbuf;
struct netif *tcpip_ip4_route(const struct ip4_addr *src, const struct ip4_addr *dest);
struct netif *tcpip_ip6_route(const struct ip6_addr *src, const struct ip6_addr *dest);
int tcpip_ip6_input_hook(struct pbuf *p, struct netif *inp);

// Internet Control Message Protocol (ICMP) options
#define LWIP_ICMP 1  // Enable ICMP (ping)

// A port can be listened on again while connections of an earlier listener use it
#define SO_REUSE 1

// TCP options
#define LWIP_TCP 1                                    // Enable TCP functionality
#define LWIP_TCP_TIMESTAMPS 1                         // Enable TCP timestamps (needed by Linux)
#define TCP_MSS 1460                                  // Maximum segment size
#define TCP_WND (4 * TCP_MSS)                         // TCP window size
#define TCP_SND_BUF (4 * TCP_MSS)                     // TCP send buffer size
#define TCP_SND_QUEUELEN (2 * TCP_SND_BUF / TCP_MSS)  // TCP send queue length
#define TCP_OOSEQ_MAX_PBUFS 8                         // Early packets a connection may keep
#define MEMP_NUM_TCP_PCB 256                          // Number of simultaneously active TCP PCBs
#define MEMP_NUM_TCP_PCB_LISTEN 256                   // Number of simultaneously active listening TCP PCBs

// UDP options
#define LWIP_UDP 1                             // Enable UDP functionality
// pc#714: accept a not-for-us UDP packet locally ONLY for the DHCP ports.
// The upstream shim set this to (1) — accept EVERY UDP port — which made lwIP
// consume every off-LAN guest UDP datagram into udp_input (dropped, no
// listener) instead of forwarding it through the selected route. Restricting it to the
// DHCP ports lets all other guest UDP forward (dst_port is network order, per
// ip4_input passing udphdr->dest; PP_NTOHS matches at compile time).
#define LWIP_IP_ACCEPT_UDP_PORT(dst_port) \
  ((dst_port) == PP_NTOHS(67) || (dst_port) == PP_NTOHS(68))
#define MEMP_NUM_UDP_PCB 256                   // Number of simultaneously active UDP PCBs

// Checksum options (packet integrity)
#define CHECKSUM_GEN_IP 1      // Generate checksums for IP packets
#define CHECKSUM_GEN_UDP 1     // Generate checksums for UDP packets
#define CHECKSUM_GEN_TCP 1     // Generate checksums for TCP segments
#define CHECKSUM_GEN_ICMP 1    // Generate checksums for ICMP segments
#define CHECKSUM_CHECK_IP 1    // Check checksums for incoming IP packets
#define CHECKSUM_CHECK_UDP 1   // Check checksums for incoming UDP packets
#define CHECKSUM_CHECK_TCP 1   // Check checksums for incoming TCP segments
#define CHECKSUM_CHECK_ICMP 1  // Check checksums for incoming ICMP segments

// Debugging options
// #define LWIP_DEBUG 1                   // Enable debugging
#define PBUF_DEBUG LWIP_DBG_ON         // Enable debugging for pbufs
#define MEMP_DEBUG LWIP_DBG_ON         // Enable debugging for memory pools
#define NETIF_DEBUG LWIP_DBG_ON        // Enable debugging for network interfaces
#define BRIDGEIF_FW_DEBUG LWIP_DBG_ON  // Enable debugging for bridge forwarding
#define ETHARP_DEBUG LWIP_DBG_ON       // Enable debugging for Ethernet ARP
#define IP_DEBUG LWIP_DBG_ON           // Enable debugging for IP
#define TCP_DEBUG LWIP_DBG_ON          // Enable debugging for TCP
#define TCP_INPUT_DEBUG LWIP_DBG_ON    // Enable debugging for TCP input
#define TCP_OUTPUT_DEBUG LWIP_DBG_ON   // Enable debugging for TCP input
#define UDP_DEBUG LWIP_DBG_ON          // Enable debugging for UDP

#endif /* LWIPOPTS_H */
