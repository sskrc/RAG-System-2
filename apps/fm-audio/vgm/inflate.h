// gzip (RFC 1952) and zlib (RFC 1950) containers around DEFLATE, for the file of a song that is compressed (.vgz, a GYMX file's data). The DEFLATE
// decoder is zlib's contrib/puff (puff.c, as it is in the pinned tarball: not ours); this file reads the container's header and gives puff a buffer. A song
// file is another person's bytes: puff reads inside the input it is told the size of, and writes inside a buffer of `max_out` bytes, which is the whole of
// what the caller is willing to hold (a stream that would make more is INF_TOO_BIG).
#ifndef FM_VGM_INFLATE_H
#define FM_VGM_INFLATE_H

#include <stddef.h>
#include <stdint.h>

namespace vgm {

enum InflateResult {
  INF_OK = 0,
  INF_BAD = -1,      // not a valid stream, or the input ended
  INF_TOO_BIG = -2,  // the output would pass max_out
  INF_NOMEM = -3,
};

// Decodes a gzip member (the header's optional fields are skipped; the trailer is not checked: a damaged CRC is a damaged song, which
// the parser of the song finds out for itself). On INF_OK *out is a malloc'd buffer of *out_len bytes (never null: one byte is
// allocated for an empty result) that the caller frees; otherwise *out is null.
int gunzip(const uint8_t *in, size_t in_len, size_t max_out, uint8_t **out, size_t *out_len);
// The same for a zlib stream (a two-byte header, no dictionary).
int unzlib(const uint8_t *in, size_t in_len, size_t max_out, uint8_t **out, size_t *out_len);

}  // namespace vgm

#endif
