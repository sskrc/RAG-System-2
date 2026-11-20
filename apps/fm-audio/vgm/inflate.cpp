#include "inflate.h"

#include <stdlib.h>
#include <string.h>

extern "C" {
#include "puff.h"  // zlib's contrib/puff, as it is in the pinned tarball (engines.json "zlib-puff"): the decoder itself is not ours
}

namespace vgm {
namespace {

// What puff does not: it writes into a buffer it is given and says when it is full. The caller's limit is the size of the buffer (the whole of what
// the caller is willing to hold), and the buffer is cut to what was made. puff reads inside the input it is told the size of.
int inflate_raw(const uint8_t *in, size_t in_len, size_t max_out, uint8_t **out, size_t *out_len) {
  *out = nullptr;
  *out_len = 0;
  if (max_out == 0) max_out = 1;
  uint8_t *dest = (uint8_t *)malloc(max_out);
  if (!dest) return INF_NOMEM;
  unsigned long destlen = (unsigned long)max_out;
  unsigned long sourcelen = (unsigned long)in_len;
  const int r = puff(dest, &destlen, in, &sourcelen);
  if (r != 0) {
    free(dest);
    return r == 1 ? INF_TOO_BIG : INF_BAD;  // 1: the output space ran out; 2: the input ended; negative: not a valid stream
  }
  uint8_t *shrunk = (uint8_t *)realloc(dest, destlen ? (size_t)destlen : 1);
  *out = shrunk ? shrunk : dest;
  *out_len = (size_t)destlen;
  return INF_OK;
}

}  // namespace

int gunzip(const uint8_t *in, size_t n, size_t max_out, uint8_t **out, size_t *out_len) {
  *out = nullptr;
  *out_len = 0;
  if (n < 18 || in[0] != 0x1f || in[1] != 0x8b || in[2] != 8) return INF_BAD;
  const unsigned flags = in[3];
  if (flags & 0xe0) return INF_BAD;  // reserved bits
  size_t pos = 10;
  if (flags & 4) {  // FEXTRA
    if (n - pos < 2) return INF_BAD;
    const size_t xlen = in[pos] | (in[pos + 1] << 8);
    pos += 2;
    if (xlen > n - pos) return INF_BAD;
    pos += xlen;
  }
  for (unsigned bit = 8; bit <= 16; bit <<= 1) {  // FNAME, FCOMMENT: zero-terminated
    if (!(flags & bit)) continue;
    while (pos < n && in[pos] != 0) pos++;
    if (pos >= n) return INF_BAD;
    pos++;
  }
  if (flags & 2) {  // FHCRC
    if (n - pos < 2) return INF_BAD;
    pos += 2;
  }
  if (pos >= n) return INF_BAD;
  return inflate_raw(in + pos, n - pos, max_out, out, out_len);
}

int unzlib(const uint8_t *in, size_t n, size_t max_out, uint8_t **out, size_t *out_len) {
  *out = nullptr;
  *out_len = 0;
  if (n < 3) return INF_BAD;
  if ((in[0] & 0x0f) != 8 || ((in[0] << 8) | in[1]) % 31 != 0 || (in[1] & 0x20)) return INF_BAD;
  return inflate_raw(in + 2, n - 2, max_out, out, out_len);
}

}  // namespace vgm
