// The parts of the PMD engine's wrapper that do not depend on a driver, moved here when FMP became a second
// engine (fm-music-viewer-f3-2026-11-15.md): the pool of buffers the page may point the module at, and the tone helpers.
// The code is what pmd/wrapper.c had; the sound and the answers of the PMD engine are the same (its goldens say so).
#include "fm98_common.h"

#include <stdlib.h>
#include <string.h>

// ---------------------------------------------------------------- the buffers

static struct {
  uint8_t *ptr;
  uint32_t len;
} pool[FM98_POOL_SLOTS];
static uint32_t pool_total;

API uint8_t *fm98_alloc(uint32_t len) {
  if (!len || len > FM98_POOL_BUFFER_MAX) return 0;
  if (pool_total + len > FM98_POOL_TOTAL_MAX) return 0;
  for (int i = 0; i < FM98_POOL_SLOTS; i++) {
    if (pool[i].ptr) continue;
    uint8_t *p = calloc(1, len);
    if (!p) return 0;
    pool[i].ptr = p;
    pool[i].len = len;
    pool_total += len;
    return p;
  }
  return 0;
}

API int fm98_free(uint8_t *ptr) {
  for (int i = 0; i < FM98_POOL_SLOTS; i++) {
    if (pool[i].ptr && pool[i].ptr == ptr) {
      pool_total -= pool[i].len;
      free(pool[i].ptr);
      pool[i].ptr = 0;
      pool[i].len = 0;
      return FM98_OK;
    }
  }
  return FM98_ERR_ARG;
}

bool fm98_in_pool(const void *p, uint64_t len) {
  if (!p || !len) return false;
  uintptr_t a = (uintptr_t)p;
  for (int i = 0; i < FM98_POOL_SLOTS; i++) {
    if (!pool[i].ptr) continue;
    uintptr_t base = (uintptr_t)pool[i].ptr;
    if (a >= base && (a - base) <= pool[i].len && len <= (uint64_t)pool[i].len - (a - base)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- tones

void fm98_tone_clear(uint32_t *t) { memset(t, 0, TONE_WORDS * sizeof(uint32_t)); }

bool fm98_rom_is_blank(const uint8_t *rom, uint32_t len) {
  for (uint32_t i = 1; i < len; i++) {
    if (rom[i] != rom[0]) return false;
  }
  return true;
}

void fm98_tone_from_file(uint32_t *out, uint32_t id, const uint8_t *b) {
  fm98_tone_clear(out);
  out[0] = id;
  for (int s = 0; s < 4; s++) {
    uint32_t *slot = &out[3 + TONE_SLOT_FIELDS * s];
    slot[0] = b[0x08 + s] & 0x1f;         // ar
    slot[1] = b[0x0c + s] & 0x1f;         // dr
    slot[2] = b[0x10 + s] & 0x1f;         // sr
    slot[3] = b[0x14 + s] & 0x0f;         // rr
    slot[4] = (b[0x14 + s] >> 4) & 0x0f;  // sl
    slot[5] = b[0x04 + s] & 0x7f;         // tl
    slot[6] = (b[0x08 + s] >> 6) & 3;     // ks
    slot[7] = b[0x00 + s] & 0x0f;         // ml
    slot[8] = (b[0x00 + s] >> 4) & 7;     // dt
    slot[9] = (b[0x0c + s] >> 7) & 1;     // am
  }
  out[1] = b[0x18] & 7;         // alg
  out[2] = (b[0x18] >> 3) & 7;  // fb
}

void fm98_tonedata_from_registers(struct fmplayer_tonedata *td, const uint8_t *r) {
  for (int c = 0; c < 6; c++) {
    const unsigned bank = 0x100u * (unsigned)(c / 3), ch = (unsigned)(c % 3);
    struct fmplayer_tonedata_channel *to = &td->ch[c];
    for (unsigned s = 0; s < 4; s++) {
      const unsigned at = bank + ch + 4 * s;
      struct fmplayer_tonedata_slot *slot = &to->slot[s];
      slot->dt = (r[0x30 + at] >> 4) & 7;
      slot->ml = r[0x30 + at] & 0x0f;
      slot->tl = r[0x40 + at] & 0x7f;
      slot->ks = (r[0x50 + at] >> 6) & 3;
      slot->ar = r[0x50 + at] & 0x1f;
      slot->ams = (r[0x60 + at] >> 7) & 1;
      slot->dr = r[0x60 + at] & 0x1f;
      slot->sr = r[0x70 + at] & 0x1f;
      slot->sl = (r[0x80 + at] >> 4) & 0x0f;
      slot->rr = r[0x80 + at] & 0x0f;
    }
    to->alg = r[bank + 0xb0 + ch] & 7;
    to->fb = (r[bank + 0xb0 + ch] >> 3) & 7;
  }
}

void fm98_put_tone(uint32_t *t, const struct fmplayer_tonedata_channel *ch, uint32_t id) {
  fm98_tone_clear(t);
  t[0] = id;
  t[1] = ch->alg;
  t[2] = ch->fb;
  for (int s = 0; s < 4; s++) {
    uint32_t *slot = &t[3 + TONE_SLOT_FIELDS * s];
    const struct fmplayer_tonedata_slot *from = &ch->slot[s];
    slot[0] = from->ar; slot[1] = from->dr; slot[2] = from->sr; slot[3] = from->rr; slot[4] = from->sl;
    slot[5] = from->tl; slot[6] = from->ks; slot[7] = from->ml; slot[8] = from->dt; slot[9] = from->ams;
  }
}

// Writes a tone record as the text a tone is written in: format 0 PMD, 1 FMP, 2 VOPM (98fmplayer's
// tonedata_ch_string), with the operators in the order 1 2 3 4. (98fmplayer's own text puts them in the order
// of the chip's registers, 1 3 2 4, and a PMD tone pasted back into MML would have its operators 2 and 3
// swapped: LOFI3.MML and the file pmdc made of it show the two orders.) buf needs 256 bytes
// (FMPLAYER_TONEDATA_STR_SIZE). Returns the length.
API int fm98_tone_string(uint32_t format, const uint32_t *tone, char *buf, uint32_t cap) {
  if (format > FMPLAYER_TONEDATA_FMT_VOPM) return FM98_ERR_ARG;
  if (!fm98_in_pool(tone, TONE_WORDS * 4) || ((uintptr_t)tone & 3)) return FM98_ERR_ARG;
  if (cap < FMPLAYER_TONEDATA_STR_SIZE || !fm98_in_pool(buf, cap)) return FM98_ERR_ARG;
  struct fmplayer_tonedata_channel ch;
  memset(&ch, 0, sizeof(ch));
  // The text is in the order of the operators, 1 2 3 4, as MML writes a tone; the record is in the order
  // of the registers, 1 3 2 4.
  static const int op_slot[4] = {0, 2, 1, 3};
  for (int s = 0; s < 4; s++) {
    const uint32_t *slot = &tone[3 + TONE_SLOT_FIELDS * op_slot[s]];
    struct fmplayer_tonedata_slot *to = &ch.slot[s];
    to->ar = slot[0]; to->dr = slot[1]; to->sr = slot[2]; to->rr = slot[3]; to->sl = slot[4];
    to->tl = slot[5]; to->ks = slot[6]; to->ml = slot[7]; to->dt = slot[8]; to->ams = slot[9];
  }
  ch.alg = tone[1] & 7;
  ch.fb = tone[2] & 7;
  tonedata_ch_string((enum fmplayer_tonedata_format)format, buf, &ch, (uint8_t)tone[0]);
  buf[cap - 1] = 0;
  return (int)strlen(buf);
}
