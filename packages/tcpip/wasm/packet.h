#ifndef PACKET_H
#define PACKET_H

#include "lwip/pbuf.h"

// The packet in one block, which is how the host reads it. lwIP may hold it in
// a chain: a reply made from fragments, a fragment of its own, a segment that
// grew. The caller frees what it gets and keeps `p`; NULL is out of memory.
static inline struct pbuf *whole_packet(struct pbuf *p) {
  if (p->len == p->tot_len) {
    pbuf_ref(p);
    return p;
  }

  return pbuf_clone(PBUF_RAW, PBUF_RAM, p);
}

#endif  // PACKET_H
