#include "song.h"

#include <stdlib.h>
#include <string.h>

#include "inflate.h"

namespace vgm {
namespace {

uint32_t rd16(const uint8_t *p) { return (uint32_t)p[0] | ((uint32_t)p[1] << 8); }
uint32_t rd32(const uint8_t *p) { return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24); }

// A small string builder for the text lines (no printf: the module has no use for it).
struct Line {
  char buf[TEXT_BYTES];
  size_t n = 0;
  void str(const char *s) {
    while (*s && n + 1 < sizeof(buf)) buf[n++] = *s++;
  }
  void num(uint32_t v) {
    char tmp[12];
    int k = 0;
    do {
      tmp[k++] = (char)('0' + v % 10);
      v /= 10;
    } while (v);
    while (k && n + 1 < sizeof(buf)) buf[n++] = tmp[--k];
  }
  void hex2(unsigned v) {
    static const char d[] = "0123456789abcdef";
    if (n + 2 < sizeof(buf)) {
      buf[n++] = d[(v >> 4) & 15];
      buf[n++] = d[v & 15];
    }
  }
  void ch(char c) {
    if (n + 1 < sizeof(buf)) buf[n++] = c;
  }
};

// UTF-16LE (a GD3 string, ending at a zero or at `max` bytes) to UTF-8. A lone surrogate becomes '?'. Returns the bytes written.
size_t utf16_to_utf8(const uint8_t *p, size_t max, uint8_t *out, size_t cap, size_t *consumed) {
  size_t i = 0, o = 0;
  while (i + 2 <= max) {
    uint32_t u = rd16(p + i);
    i += 2;
    if (u == 0) break;
    if (u >= 0xd800 && u < 0xdc00 && i + 2 <= max && rd16(p + i) >= 0xdc00 && rd16(p + i) < 0xe000) {
      u = 0x10000 + ((u - 0xd800) << 10) + (rd16(p + i) - 0xdc00);
      i += 2;
    } else if (u >= 0xd800 && u < 0xe000) {
      u = '?';
    }
    if (u < 0x80) {
      if (o + 1 > cap) break;
      out[o++] = (uint8_t)u;
    } else if (u < 0x800) {
      if (o + 2 > cap) break;
      out[o++] = (uint8_t)(0xc0 | (u >> 6));
      out[o++] = (uint8_t)(0x80 | (u & 0x3f));
    } else if (u < 0x10000) {
      if (o + 3 > cap) break;
      out[o++] = (uint8_t)(0xe0 | (u >> 12));
      out[o++] = (uint8_t)(0x80 | ((u >> 6) & 0x3f));
      out[o++] = (uint8_t)(0x80 | (u & 0x3f));
    } else {
      if (o + 4 > cap) break;
      out[o++] = (uint8_t)(0xf0 | (u >> 18));
      out[o++] = (uint8_t)(0x80 | ((u >> 12) & 0x3f));
      out[o++] = (uint8_t)(0x80 | ((u >> 6) & 0x3f));
      out[o++] = (uint8_t)(0x80 | (u & 0x3f));
    }
  }
  *consumed = i;
  return o;
}

// VGM: the number of operand bytes of a command, or -1 for a command the format does not define (which the song may not use).
// 0x67 (data block) is not here: its length is in the data.
int vgm_operands(unsigned c) {
  if (c >= 0x30 && c <= 0x3f) return 1;
  if (c >= 0x40 && c <= 0x4e) return 2;
  if (c == 0x4f || c == 0x50) return 1;
  if (c >= 0x51 && c <= 0x5f) return 2;
  if (c == 0x61) return 2;
  if (c == 0x62 || c == 0x63) return 0;
  if (c == 0x64) return 3;
  if (c == 0x68) return 11;
  if (c >= 0x70 && c <= 0x8f) return 0;
  switch (c) {
    case 0x90: case 0x91: return 4;
    case 0x92: return 5;
    case 0x93: return 10;
    case 0x94: return 1;
    case 0x95: return 4;
    default: break;
  }
  if (c >= 0xa0 && c <= 0xbf) return 2;
  if (c >= 0xc0 && c <= 0xdf) return 3;
  if (c >= 0xe0) return 4;
  return -1;
}

struct YmCmd {
  int8_t type;  // -1: a chip that is not played
  uint8_t port;
};
// The commands 0x51..0x5f; the second chip's 0xa1..0xaf are these 0x50 down.
YmCmd ym_cmd(unsigned base) {
  switch (base) {
    case 0x51: return {T_YM2413, 0};
    case 0x52: return {T_YM2612, 0};
    case 0x53: return {T_YM2612, 1};
    case 0x54: return {T_YM2151, 0};
    case 0x55: return {T_YM2203, 0};
    case 0x56: return {T_YM2608, 0};
    case 0x57: return {T_YM2608, 1};
    case 0x58: return {T_YM2610, 0};
    case 0x59: return {T_YM2610, 1};
    case 0x5a: return {T_YM3812, 0};
    case 0x5b: return {T_YM3526, 0};
    case 0x5c: return {T_Y8950, 0};
    case 0x5e: return {T_YMF262, 0};
    case 0x5f: return {T_YMF262, 1};
    default: return {-1, 0};
  }
}

}  // namespace

const char *chip_name(int type) {
  static const char *const names[T_COUNT] = {"YM2612", "YM2151", "YM2413", "YM2203", "YM2608", "YM2610", "YM3812", "YM3526", "Y8950", "YMF262", "SN76489", "AY8910"};
  return type >= 0 && type < T_COUNT ? names[type] : "?";
}

uint32_t chip_rate(int type, uint32_t clock) {
  uint32_t div;
  switch (type) {
    case T_YM2612: div = 144; break;
    case T_YM2151: div = 64; break;
    case T_YM2413: div = 72; break;
    case T_YM2203: div = 72; break;
    case T_YM2608: div = 144; break;
    case T_YM2610: div = 144; break;
    case T_YM3812: case T_YM3526: case T_Y8950: div = 72; break;
    case T_YMF262: div = 288; break;
    case T_SN76489: case T_AY8910:
      return clock >= 100000 && clock <= 8000000 ? clock : 0;
    default: return 0;
  }
  const uint32_t rate = clock / div;
  return rate >= 1000 && rate <= 400000 ? rate : 0;
}

void Song::clear() {
  free(data);
  free(bank);
  free(rom_a);
  free(rom_b);
  data = bank = rom_a = rom_b = nullptr;
  len = start = end = loop = 0;
  fmt = FMT_NONE;
  version = 0;
  nchips = 0;
  memset(chip_of, -1, sizeof(chip_of));
  memset(s98_dev, -1, sizeof(s98_dev));
  s98_ndev = 0;
  s98_num = 10;
  s98_den = 1000;
  dro_hw = dro_short = dro_long = dro_codemap_len = 0;
  memset(dro_codemap, 0, sizeof(dro_codemap));
  gym_loop_frames = 0;
  loop_base = 0;
  loop_modifier = 0;
  volume_modifier = 0;
  bank_len = rom_a_len = rom_b_len = 0;
  bank_cap = rom_a_cap = rom_b_cap = 0;
  nblocks = 0;
  total_frames = loop_frame = loop_frames = 0;
  has_loop = false;
  skipped = 0;
  nunsupported = 0;
  memset(text_len, 0, sizeof(text_len));
}

void Song::set_text(int line, const uint8_t *bytes, size_t n) {
  if (line < 0 || line >= TEXT_LINES) return;
  if (n > TEXT_BYTES) n = TEXT_BYTES;
  // a line's trailing blanks and zeros are not text
  while (n > 0 && (bytes[n - 1] == 0 || bytes[n - 1] == ' ')) n--;
  memcpy(text[line], bytes, n);
  text_len[line] = (uint16_t)n;
}

void Song::set_text_cstr(int line, const char *s) { set_text(line, (const uint8_t *)s, strlen(s)); }

void Song::note_unsupported(const char *name, uint32_t clock) {
  if (nunsupported >= UNSUPPORTED_MAX) return;
  size_t k = 0;
  while (name[k] && k < sizeof(unsupported[0]) - 1) {
    unsupported[nunsupported][k] = name[k];
    k++;
  }
  unsupported[nunsupported][k] = 0;
  unsupported_clock[nunsupported] = clock;
  nunsupported++;
}

int Song::add_chip(int type, int inst, uint32_t clock, int pan) {
  if (clock == 0 || inst < 0 || inst > 1) return OK;
  if (chip_of[type][inst] >= 0) return OK;
  if (chip_rate(type, clock) == 0) {
    note_unsupported(chip_name(type), clock);
    skipped |= SK_CLOCK;
    return OK;
  }
  if (nchips >= CHIPS_MAX) {
    skipped |= SK_TOO_MANY;
    return OK;
  }
  ChipSpec &c = chips[nchips];
  memset(&c, 0, sizeof(c));
  c.type = (uint8_t)type;
  c.inst = (uint8_t)inst;
  c.pan = (uint8_t)pan;
  c.clock = clock;
  c.sn_feedback = 9;
  c.sn_width = 16;
  chip_of[type][inst] = (int8_t)nchips;
  nchips++;
  return OK;
}

// Makes the buffer hold `want` bytes (zeros past what was there), growing by doubling: a song may name thousands of blocks, and a buffer that is
// reallocated to the exact size each time is copied as many times.
uint8_t *Song::grow(uint8_t **buf, uint32_t *cap, uint32_t want, uint32_t limit) {
  if (want > limit) return nullptr;
  if (want <= *cap) return *buf;
  uint64_t c = *cap ? (uint64_t)*cap * 2 : 65536;
  if (c < want) c = want;
  if (c > limit) c = limit;
  uint8_t *grown = (uint8_t *)realloc(*buf, (size_t)c);
  if (!grown) return nullptr;
  memset(grown + *cap, 0, (size_t)c - *cap);
  *buf = grown;
  *cap = (uint32_t)c;
  return grown;
}

int Song::apply_block(const Op &op) {
  const unsigned type = op.sub;
  const uint8_t *p = data + op.a[0];
  const uint32_t n = op.n;
  if (type == 0x00) {
    if (n > BANK_MAX || bank_len + n > BANK_MAX) return ERR_SIZE;
    const uint32_t at = bank_len;
    if (!grow(&bank, &bank_cap, at + n, BANK_MAX)) return ERR_NOMEM;
    if (n) memcpy(bank + at, p, n);
    bank_len = at + n;
    if (nblocks < BLOCKS_MAX) {
      blocks[nblocks].start = at;
      blocks[nblocks].len = n;
      nblocks++;
    }
  } else if (type >= 0x40 && type <= 0x7f) {
    skipped |= SK_COMPRESSED;
  } else if (type == 0x81 || type == 0x82 || type == 0x83 || type == 0x88) {
    if (n < 8) return OK;
    const uint32_t total = rd32(p), at = rd32(p + 4);
    const uint32_t have = n - 8;
    uint8_t **buf = type == 0x82 ? &rom_a : &rom_b;
    uint32_t *buf_len = type == 0x82 ? &rom_a_len : &rom_b_len;
    uint32_t *buf_cap = type == 0x82 ? &rom_a_cap : &rom_b_cap;
    if (total > ROM_MAX) return ERR_SIZE;
    if (!grow(buf, buf_cap, total, ROM_MAX)) return ERR_NOMEM;
    if (total > *buf_len) *buf_len = total;
    if (at >= total) return OK;
    uint32_t copy = have < total - at ? have : total - at;
    if (copy) memcpy(*buf + at, p + 8, copy);
  }
  return OK;
}

void Song::gd3(size_t off) {
  // off: absolute. "Gd3 ", a version, a length, then eleven strings of UTF-16LE.
  if (off < start || off > len || len - off < 12 || memcmp(data + off, "Gd3 ", 4) != 0) return;
  const uint32_t n = rd32(data + off + 8);
  const size_t room = len - off - 12;
  size_t left = n < room ? n : room;
  const uint8_t *p = data + off + 12;
  static const int lines[11] = {TL_TITLE, TL_TITLE_JP, TL_GAME, TL_GAME_JP, TL_SYSTEM, TL_SYSTEM_JP, TL_AUTHOR, TL_AUTHOR_JP, TL_DATE, TL_CONVERTER, TL_NOTES};
  for (int i = 0; i < 11 && left >= 2; i++) {
    uint8_t out[TEXT_BYTES];
    size_t used = 0;
    const size_t m = utf16_to_utf8(p, left, out, sizeof(out), &used);
    set_text(lines[i], out, m);
    p += used;
    left -= used;
  }
}

void Song::s98_tags(size_t off) {
  if (off == 0 || off >= len || len - off < 6) return;
  const uint8_t *p = data + off;
  size_t n = len - off;
  if (n >= 3 && p[0] == 0xef && p[1] == 0xbb && p[2] == 0xbf) {
    p += 3;
    n -= 3;
  }
  if (n < 5 || memcmp(p, "[S98]", 5) != 0) return;
  p += 5;
  n -= 5;
  if (n >= 3 && p[0] == 0xef && p[1] == 0xbb && p[2] == 0xbf) {  // the byte order mark of UTF-8 may come after the marker
    p += 3;
    n -= 3;
  }
  size_t i = 0;
  while (i < n && p[i] != 0) {
    size_t eol = i;
    while (eol < n && p[eol] != '\n' && p[eol] != 0) eol++;
    size_t e = eol;
    if (e > i && p[e - 1] == '\r') e--;
    size_t eq = i;
    while (eq < e && p[eq] != '=') eq++;
    if (eq < e) {
      const size_t klen = eq - i;
      const uint8_t *v = p + eq + 1;
      const size_t vlen = e - eq - 1;
      struct Key {
        const char *name;
        int line;
      };
      static const Key keys[] = {{"title", TL_TITLE}, {"artist", TL_AUTHOR}, {"game", TL_GAME}, {"year", TL_DATE}, {"s98by", TL_CONVERTER},
                                 {"comment", TL_NOTES}, {"system", TL_SYSTEM}};
      for (const Key &k : keys) {
        bool same = strlen(k.name) == klen;
        for (size_t c = 0; same && c < klen; c++) {
          const unsigned a = p[i + c];
          same = (a >= 'A' && a <= 'Z' ? a + 32 : a) == (unsigned)(unsigned char)k.name[c];  // the tag names are not case-sensitive
        }
        if (same) {
          set_text(k.line, v, vlen);
          break;
        }
      }
    }
    i = eol < n && p[eol] == '\n' ? eol + 1 : eol;
  }
}

int Song::load(const uint8_t *file, size_t n) {
  clear();
  if (n == 0 || n > SONG_MAX) return ERR_SIZE;
  int r;
  if (n >= 2 && file[0] == 0x1f && file[1] == 0x8b) {
    size_t out_len = 0;
    const int g = gunzip(file, n, UNPACKED_MAX, &data, &out_len);
    if (g == INF_TOO_BIG) return ERR_SIZE;
    if (g == INF_NOMEM) return ERR_NOMEM;
    if (g != INF_OK) return ERR_FORMAT;
    len = out_len;
    if (len < 4 || memcmp(data, "Vgm ", 4) != 0) {
      clear();
      return ERR_FORMAT;
    }
    fmt = FMT_VGZ;
    r = load_vgm();
  } else {
    data = (uint8_t *)malloc(n);
    if (!data) return ERR_NOMEM;
    memcpy(data, file, n);
    len = n;
    if (n >= 4 && memcmp(data, "Vgm ", 4) == 0) {
      fmt = FMT_VGM;
      r = load_vgm();
    } else if (n >= 3 && memcmp(data, "S98", 3) == 0) {
      fmt = FMT_S98;
      r = load_s98();
    } else if (n >= 8 && memcmp(data, "DBRAWOPL", 8) == 0) {
      fmt = FMT_DRO;
      r = load_dro();
    } else if (n >= 4 && memcmp(data, "GYMX", 4) == 0) {
      fmt = FMT_GYM;
      r = load_gym(true);
    } else {
      fmt = FMT_GYM;
      r = load_gym(false);
    }
  }
  if (r == OK) r = scan();
  if (r != OK) clear();
  return r;
}

// ---------------------------------------------------------------- VGM

int Song::load_vgm() {
  if (len < 0x40) return ERR_FORMAT;
  version = rd32(data + 8);
  if (version < 0x100 || version > 0x1ff) return ERR_FORMAT;
  uint64_t st = 0x40;
  if (version >= 0x150) {
    const uint32_t o = rd32(data + 0x34);
    if (o != 0) st = (uint64_t)0x34 + o;
  }
  if (st < 0x40 || st > len) return ERR_FORMAT;
  start = (size_t)st;
  end = len;
  // the header is read where it is part of the header: a value beyond the data's start is zero
  const size_t hdr = start < 0x100 ? start : 0x100;
  auto h32 = [&](size_t off) -> uint32_t { return off + 4 <= hdr ? rd32(data + off) : 0; };
  auto h16 = [&](size_t off) -> uint32_t { return off + 2 <= hdr ? rd16(data + off) : 0; };
  auto h8 = [&](size_t off) -> uint32_t { return off + 1 <= hdr ? data[off] : 0; };

  const uint32_t eof = h32(4);
  if ((uint64_t)eof + 4 >= start && (uint64_t)eof + 4 < len) end = (size_t)eof + 4;
  const uint32_t gd3_rel = h32(0x14);
  const uint64_t gd3_abs = gd3_rel ? (uint64_t)0x14 + gd3_rel : 0;
  if (gd3_abs >= start && gd3_abs < end) end = (size_t)gd3_abs;

  const uint32_t loop_rel = h32(0x1c);
  if (loop_rel) {
    const uint64_t at = (uint64_t)0x1c + loop_rel;
    if (at >= start && at < end) loop = (size_t)at;
  }
  if (version >= 0x151) loop_modifier = (uint8_t)h8(0x7f);
  if (version >= 0x160) {
    loop_base = (int8_t)h8(0x7e);
    volume_modifier = (int8_t)h8(0x7c);
  }

  // the second chips' clocks of the extra header (1.70)
  uint32_t second_clock[24];
  memset(second_clock, 0, sizeof(second_clock));
  if (version >= 0x170) {
    const uint32_t rel = h32(0xbc);
    const uint64_t eh = rel ? (uint64_t)0xbc + rel : 0;
    if (eh && eh + 12 <= len) {
      const uint32_t clk_rel = rd32(data + eh + 4);
      const uint64_t clk = clk_rel ? eh + 4 + clk_rel : 0;
      if (clk && clk + 1 <= len) {
        const unsigned count = data[clk];
        for (unsigned i = 0; i < count && clk + 1 + (uint64_t)5 * (i + 1) <= len; i++) {
          const uint8_t *e = data + clk + 1 + 5 * i;
          if (e[0] < 24) second_clock[e[0]] = rd32(e + 1) & 0x3fffffff;
        }
      }
    }
  }

  struct HeaderChip {
    size_t off;
    int type;       // -1: not played
    const char *name;
    int id;         // the number the extra header and the DAC stream commands call it by (the order of the header)
  };
  const HeaderChip chips_in_header[] = {
      {0x0c, T_SN76489, "SN76489", 0},   {0x10, T_YM2413, "YM2413", 1},     {0x2c, T_YM2612, "YM2612", 2},     {0x30, T_YM2151, "YM2151", 3},
      {0x38, -1, "Sega PCM", 4},         {0x40, -1, "RF5C68", 5},           {0x44, T_YM2203, "YM2203", 6},     {0x48, T_YM2608, "YM2608", 7},
      {0x4c, T_YM2610, "YM2610", 8},     {0x50, T_YM3812, "YM3812", 9},     {0x54, T_YM3526, "YM3526", 10},    {0x58, T_Y8950, "Y8950", 11},
      {0x5c, T_YMF262, "YMF262", 12},    {0x60, -1, "YMF278B", 13},         {0x64, -1, "YMF271", 14},          {0x68, -1, "YMZ280B", 15},
      {0x6c, -1, "RF5C164", 16},         {0x70, -1, "PWM", 17},             {0x74, T_AY8910, "AY8910", 18},    {0x80, -1, "GameBoy DMG", 19},
      {0x84, -1, "NES APU", 20},         {0x88, -1, "MultiPCM", 21},        {0x8c, -1, "uPD7759", 22},         {0x90, -1, "OKIM6258", 23},
      {0x98, -1, "OKIM6295", 24},        {0x9c, -1, "K051649", 25},         {0xa0, -1, "K054539", 26},         {0xa4, -1, "HuC6280", 27},
      {0xa8, -1, "C140", 28},            {0xac, -1, "K053260", 29},         {0xb0, -1, "Pokey", 30},           {0xb4, -1, "QSound", 31},
  };
  const uint32_t clk2413 = h32(0x10);
  for (const HeaderChip &hc : chips_in_header) {
    uint32_t clock = h32(hc.off);
    // 1.01 and earlier keep the YM2612's and the YM2151's clock in the YM2413's field
    if (version <= 0x101 && clock == 0 && (hc.type == T_YM2612 || hc.type == T_YM2151)) clock = clk2413;
    if (clock == 0) continue;
    const bool dual = (clock & 0x40000000u) != 0;
    uint32_t value = clock & 0x3fffffffu;
    if (hc.type == T_SN76489 && (clock & 0x80000000u)) {  // with bit 30 as well: the NeoGeo Pocket's T6W28
      if (dual) {
        note_unsupported("T6W28", value);
        skipped |= SK_T6W28;
        continue;
      }
    }
    if (hc.type < 0) {
      note_unsupported(hc.name, value);
      if (dual) note_unsupported(hc.name, value);
      continue;
    }
    const int before = nchips;
    add_chip(hc.type, 0, value, PAN_CENTER);
    if (dual) {
      const uint32_t v2 = hc.id < 24 && second_clock[hc.id] ? second_clock[hc.id] : value;
      add_chip(hc.type, 1, v2, PAN_CENTER);
    }
    for (int i = before; i < nchips; i++) {
      ChipSpec &c = chips[i];
      if (c.type == T_YM2610 && (clock & 0x80000000u)) c.variant = 1;
      if (c.type == T_AY8910) c.variant = (uint8_t)h8(0x78);
      if (c.type == T_SN76489) {
        c.sn_feedback = version >= 0x110 ? (uint16_t)h16(0x28) : 9;
        c.sn_width = version >= 0x110 ? (uint8_t)h8(0x2a) : 16;
        c.sn_flags = version >= 0x151 ? (uint8_t)h8(0x2b) : 0;
        if (c.sn_feedback == 0) c.sn_feedback = 9;
        if (c.sn_width == 0 || c.sn_width > 16) c.sn_width = 16;
      }
    }
  }

  gd3((size_t)gd3_abs);
  Line f;
  f.str(fmt == FMT_VGZ ? "VGZ (VGM " : "VGM ");
  f.num((version >> 8) & 0xf);
  f.ch('.');
  f.hex2(version & 0xff);
  if (fmt == FMT_VGZ) f.ch(')');
  set_text(TL_FORMAT, (const uint8_t *)f.buf, f.n);
  return OK;
}

// ---------------------------------------------------------------- S98

int Song::load_s98() {
  if (len < 0x20) return ERR_FORMAT;
  const char v = (char)data[3];
  if (v < '0' || v > '9') return ERR_FORMAT;
  if (v != '0' && v != '1' && v != '3') return ERR_UNSUPPORTED;
  version = v == '3' ? 3 : 1;
  s98_num = rd32(data + 4);
  s98_den = rd32(data + 8);
  if (s98_num == 0) s98_num = 10;
  if (s98_den == 0) s98_den = 1000;
  if (s98_num > (1u << 20) || s98_den > (1u << 20)) return ERR_FORMAT;
  if (rd32(data + 0x0c) != 0) return ERR_UNSUPPORTED;  // compressed
  const uint32_t tag = rd32(data + 0x10), dump = rd32(data + 0x14), loop_at = rd32(data + 0x18);
  if (dump < 0x20 || dump >= len) return ERR_FORMAT;
  start = dump;
  end = tag > dump && tag <= len ? tag : len;
  if (loop_at != 0 && loop_at >= start && loop_at < end) loop = loop_at;
  struct Dev {
    uint32_t type, clock;
  } devs[S98_DEVICES_MAX];
  int ndev = 0;
  if (version == 1) {
    devs[ndev++] = {4, 7987200};
  } else {
    const uint32_t count = rd32(data + 0x1c);
    if (count == 0) {
      devs[ndev++] = {4, 7987200};
    } else {
      if (count > S98_DEVICES_MAX || 0x20 + (uint64_t)16 * count > start) return ERR_FORMAT;
      for (uint32_t i = 0; i < count; i++) devs[ndev++] = {rd32(data + 0x20 + 16 * i), rd32(data + 0x24 + 16 * i)};
    }
  }
  s98_ndev = ndev;
  for (int i = 0; i < ndev; i++) {
    int type = -1;
    uint32_t def = 0;
    switch (devs[i].type) {
      case 1: case 15: type = T_AY8910; def = 1789773; break;
      case 2: type = T_YM2203; def = 3993600; break;
      case 3: type = T_YM2612; def = 7670454; break;
      case 4: type = T_YM2608; def = 7987200; break;
      case 5: type = T_YM2151; def = 3579545; break;
      case 6: type = T_YM2413; def = 3579545; break;
      case 7: type = T_YM3526; def = 3579545; break;
      case 8: type = T_YM3812; def = 3579545; break;
      case 9: type = T_YMF262; def = 14318180; break;
      case 16: type = T_SN76489; def = 3579545; break;
      default: break;
    }
    if (type < 0) {
      if (devs[i].type != 0) {
        Line name;
        name.str("S98 device ");
        name.num(devs[i].type);
        name.buf[name.n] = 0;
        note_unsupported(name.buf, devs[i].clock);
      }
      continue;
    }
    const uint32_t clock = devs[i].clock ? devs[i].clock : def;
    // a device that is a chip already (two of the same type) is the second instance
    const int inst = chip_of[type][0] >= 0 ? 1 : 0;
    const int before = nchips;
    add_chip(type, inst, clock, PAN_CENTER);
    if (nchips > before) s98_dev[i] = (int8_t)(nchips - 1);
  }
  s98_tags(tag);
  Line f;
  f.str("S98 v");
  f.num(version);
  set_text(TL_FORMAT, (const uint8_t *)f.buf, f.n);
  return OK;
}

// ---------------------------------------------------------------- GYM

int Song::load_gym(bool gymx) {
  start = 0;
  end = len;
  add_chip(T_YM2612, 0, 7670454, PAN_CENTER);
  add_chip(T_SN76489, 0, 3579545, PAN_CENTER);
  if (gymx) {
    if (len < 0x1ac) return ERR_FORMAT;
    set_text(TL_TITLE, data + 0x04, 32);
    set_text(TL_GAME, data + 0x24, 32);
    set_text(TL_DATE, data + 0x44, 32);
    set_text(TL_CONVERTER, data + 0x84, 32);
    set_text(TL_NOTES, data + 0xa4, 256);
    gym_loop_frames = rd32(data + 0x1a4);
    // the size of the rest of the file when it is zlib-compressed (the packed size), or 0
    const uint32_t packed = rd32(data + 0x1a8);
    if (packed != 0) {
      const size_t have = len - 0x1ac;
      if (packed > have) return ERR_FORMAT;
      uint8_t *out = nullptr;
      size_t out_len = 0;
      const int r = unzlib(data + 0x1ac, packed, UNPACKED_MAX, &out, &out_len);
      if (r == INF_NOMEM) return ERR_NOMEM;
      if (r != INF_OK) return r == INF_TOO_BIG ? ERR_SIZE : ERR_FORMAT;
      free(data);
      data = out;
      len = out_len;
      start = 0;
    } else {
      start = 0x1ac;
    }
    end = len;
    set_text_cstr(TL_FORMAT, "GYMX");
  } else {
    set_text_cstr(TL_FORMAT, "GYM");
  }
  version = 1;
  return OK;
}

// ---------------------------------------------------------------- DRO

int Song::load_dro() {
  if (len < 0x18) return ERR_FORMAT;
  const uint32_t major = rd16(data + 8), minor = rd16(data + 10);
  if ((major == 0 && minor == 1) || (major == 1 && minor == 0)) {
    // 0.1 (1.0 before DOSBox 0.73): the length in ms, the length in bytes, the hardware (a byte, or a 32-bit word)
    version = 1;
    const uint32_t bytes = rd32(data + 16);
    const unsigned hw = data[20];
    const bool word = data[21] == 0 && data[22] == 0 && data[23] == 0;
    start = word ? 0x18 : 0x15;
    if (start > len) return ERR_FORMAT;
    end = bytes <= len - start ? start + bytes : len;
    if (hw > 2) return ERR_UNSUPPORTED;
    dro_hw = (uint8_t)(hw == 0 ? 0 : hw == 1 ? 2 : 1);  // to the numbering of 2.0
  } else if (major == 2 && minor == 0) {
    if (len < 0x1a) return ERR_FORMAT;
    version = 2;
    const uint32_t pairs = rd32(data + 12);
    const unsigned hw = data[20], format = data[21], compression = data[22];
    dro_short = data[23];
    dro_long = data[24];
    dro_codemap_len = data[25];
    if (hw > 2) return ERR_UNSUPPORTED;
    if (format != 0 || compression != 0) return ERR_UNSUPPORTED;
    if (dro_codemap_len > 128) return ERR_FORMAT;
    if (len < 0x1a + (size_t)dro_codemap_len) return ERR_FORMAT;
    memcpy(dro_codemap, data + 0x1a, dro_codemap_len);
    dro_hw = (uint8_t)hw;
    start = 0x1a + dro_codemap_len;
    const uint64_t want = (uint64_t)pairs * 2;
    end = want <= len - start ? start + (size_t)want : len;
  } else {
    return ERR_UNSUPPORTED;
  }
  if (dro_hw == 2) {
    add_chip(T_YMF262, 0, 14318180, PAN_CENTER);
  } else if (dro_hw == 1) {
    add_chip(T_YM3812, 0, 3579545, PAN_LEFT);
    add_chip(T_YM3812, 1, 3579545, PAN_RIGHT);
  } else {
    add_chip(T_YM3812, 0, 3579545, PAN_CENTER);
  }
  Line f;
  f.str("DRO ");
  f.str(version == 1 ? "0.1" : "2.0");
  set_text(TL_FORMAT, (const uint8_t *)f.buf, f.n);
  return OK;
}

// ---------------------------------------------------------------- the scan

int Song::scan() {
  Cursor c;
  c.start(this);
  uint64_t t = 0;
  uint64_t loop_t = 0;
  bool loop_seen = false;
  bool gym_loop = fmt == FMT_GYM && gym_loop_frames > 0;
  uint32_t instant = 0;
  for (;;) {
    if (c.boundary() && !loop_seen) {
      if (gym_loop ? c.frames() == gym_loop_frames : (loop != 0 && c.pos() == loop)) {
        loop_seen = true;
        loop_t = t;
        if (gym_loop) loop = c.pos();
      }
    }
    const Op op = c.next();
    if (op.kind == OP_END) break;
    if (op.kind == OP_WAIT) {
      t += op.n;
      instant = 0;
      if (t >= (uint64_t)LENGTH_MAX) {
        t = LENGTH_MAX;
        skipped |= SK_TRUNCATED;
        break;
      }
      continue;
    }
    if (++instant > INSTANT_OPS_MAX) return ERR_STALLED;
    if (op.kind == OP_BLOCK) {
      const int r = apply_block(op);
      if (r != OK) return r;
    } else if (op.kind == OP_STREAM && op.sub == 0x90 && (op.a[1] & 0x7f) != 2) {
      skipped |= SK_DAC_STREAM;
    }
  }
  if (c.bad()) return ERR_FORMAT;
  skipped |= c.flags();
  total_frames = (uint32_t)t;
  has_loop = loop_seen && loop != 0 && t > loop_t;
  if (has_loop) {
    loop_frame = (uint32_t)loop_t;
    loop_frames = (uint32_t)(t - loop_t);
  } else {
    loop = 0;
  }
  // what plays
  Line chips_line;
  // in the order of the types (the FM chips first), as the voices are listed
  for (int t = 0, k = 0; t < T_COUNT; t++) {
    for (int inst = 0; inst < 2; inst++) {
      const int i = chip_of[t][inst];
      if (i < 0) continue;
      if (k++) chips_line.str("; ");
      chips_line.str(chip_name(chips[i].type));
      chips_line.ch(' ');
      chips_line.num(chips[i].clock);
      chips_line.str(" Hz");
    }
  }
  set_text(TL_CHIPS, (const uint8_t *)chips_line.buf, chips_line.n);
  Line un;
  for (int i = 0; i < nunsupported; i++) {
    if (i) un.ch(';');
    un.str(unsupported[i]);
  }
  set_text(TL_UNSUPPORTED, (const uint8_t *)un.buf, un.n);
  Line fl;
  static const struct {
    uint32_t bit;
    const char *token;
  } kTokens[] = {{SK_DAC_STREAM, "dacstream"}, {SK_COMPRESSED, "compressed"}, {SK_RAM_WRITE, "ramwrite"}, {SK_T6W28, "t6w28"},
                 {SK_CLOCK, "clock"}, {SK_TRUNCATED, "truncated"}, {SK_TOO_MANY, "toomany"}};
  for (const auto &k : kTokens) {
    if (!(skipped & k.bit)) continue;
    if (fl.n) fl.ch(';');
    fl.str(k.token);
  }
  set_text(TL_NOTES_FLAGS, (const uint8_t *)fl.buf, fl.n);
  return OK;
}

// ---------------------------------------------------------------- the cursor

void Cursor::start(const Song *song) {
  s_ = song;
  pos_ = song->start;
  npend_ = 0;
  bad_ = false;
  ended_ = false;
  dac_pos_ = 0;
  rem_ = 0;
  frames_ = 0;
  gym_spent_ = gym_dac_ = gym_gap_ = 0;
  dro_sel_ = 0;
  flags_ = 0;
}

void Cursor::jump_loop() {
  pos_ = s_->loop;
  npend_ = 0;
  ended_ = false;
  rem_ = 0;
  dro_sel_ = 0;
}

void Cursor::push(const Op &op) { pend_[npend_++] = op; }

Op Cursor::next() {
  if (npend_ > 0) {
    // the operations of one command come out in the order they were pushed
    const Op op = pend_[0];
    for (int i = 1; i < npend_; i++) pend_[i - 1] = pend_[i];
    npend_--;
    return op;
  }
  if (ended_) return Op{OP_END, 0, 0, 0, 0, 0, 0, {0, 0, 0, 0}};
  Op op;
  switch (s_->fmt) {
    case FMT_VGM: case FMT_VGZ: op = next_vgm(); break;
    case FMT_S98: op = next_s98(); break;
    case FMT_GYM: op = next_gym(); break;
    case FMT_DRO: op = next_dro(); break;
    default: op = Op{OP_END, 0, 0, 0, 0, 0, 0, {0, 0, 0, 0}}; break;
  }
  if (op.kind == OP_END) ended_ = true;
  return op;
}

namespace {
Op mk(OpKind kind) {
  Op op;
  memset(&op, 0, sizeof(op));
  op.kind = kind;
  return op;
}
Op mk_write(int chip, unsigned port, unsigned reg, unsigned val) {
  Op op = mk(OP_WRITE);
  op.chip = (uint8_t)chip;
  op.port = (uint8_t)port;
  op.reg = reg;
  op.val = val;
  return op;
}
Op mk_wait(uint32_t n) {
  Op op = mk(OP_WAIT);
  op.n = n;
  return op;
}
}  // namespace

Op Cursor::next_vgm() {
  const Song &s = *s_;
  if (pos_ >= s.end) return mk(OP_END);
  const unsigned c = s.data[pos_];
  if (c == 0x66) return mk(OP_END);
  if (c == 0x67) {
    if (s.end - pos_ < 7 || s.data[pos_ + 1] != 0x66) {
      if (s.end - pos_ >= 2 && s.data[pos_ + 1] != 0x66) bad_ = true;
      return mk(OP_END);
    }
    const uint32_t n = rd32(s.data + pos_ + 3);
    if (n > s.end - pos_ - 7) return mk(OP_END);  // the file ends inside the block
    Op op = mk(OP_BLOCK);
    op.sub = s.data[pos_ + 2];
    op.n = n;
    op.a[0] = (uint32_t)(pos_ + 7);
    pos_ += 7 + (size_t)n;
    return op;
  }
  const int k = vgm_operands(c);
  if (k < 0) {
    bad_ = true;
    return mk(OP_END);
  }
  if (s.end - pos_ < (size_t)k + 1) return mk(OP_END);  // truncated
  const uint8_t *a = s.data + pos_ + 1;
  pos_ += (size_t)k + 1;
  if (c >= 0x70 && c <= 0x7f) return mk_wait((c & 15) + 1);
  if (c == 0x61) return mk_wait(rd16(a));
  if (c == 0x62) return mk_wait(735);
  if (c == 0x63) return mk_wait(882);
  if (c >= 0x80 && c <= 0x8f) {
    const int chip = s.chip_of[T_YM2612][0];
    const uint32_t n = c & 15;
    if (chip >= 0 && dac_pos_ < s.bank_len) {
      const Op w = mk_write(chip, 0, 0x2a, s.bank[dac_pos_]);
      dac_pos_++;
      if (n) push(mk_wait(n));
      return w;
    }
    return mk_wait(n);
  }
  if (c == 0x50 || c == 0x30 || c == 0x4f || c == 0x3f) {
    const int inst = (c == 0x30 || c == 0x3f) ? 1 : 0;
    const int chip = s.chip_of[T_SN76489][inst];
    if (chip < 0) return mk_wait(0);
    return mk_write(chip, (c == 0x4f || c == 0x3f) ? 1 : 0, 0, a[0]);
  }
  if ((c >= 0x51 && c <= 0x5f) || (c >= 0xa1 && c <= 0xaf)) {
    const int inst = c >= 0xa1 ? 1 : 0;
    const YmCmd y = ym_cmd(inst ? c - 0x50 : c);
    if (y.type < 0) return mk_wait(0);
    const int chip = s.chip_of[y.type][inst];
    if (chip < 0) return mk_wait(0);
    return mk_write(chip, y.port, a[0], a[1]);
  }
  if (c == 0xa0) {
    const int chip = s.chip_of[T_AY8910][(a[0] >> 7) & 1];
    if (chip < 0) return mk_wait(0);
    return mk_write(chip, 0, a[0] & 0x7f, a[1]);
  }
  if (c == 0xe0) {
    dac_pos_ = rd32(a);
    return mk_wait(0);
  }
  if (c >= 0x90 && c <= 0x95) {
    Op op = mk(OP_STREAM);
    op.sub = (uint8_t)c;
    switch (c) {
      case 0x90: op.a[0] = a[0]; op.a[1] = a[1]; op.a[2] = a[2]; op.a[3] = a[3]; break;
      case 0x91: op.a[0] = a[0]; op.a[1] = a[1]; op.a[2] = a[2]; op.a[3] = a[3]; break;
      case 0x92: op.a[0] = a[0]; op.a[1] = rd32(a + 1); break;
      case 0x93: op.a[0] = a[0]; op.a[1] = rd32(a + 1); op.a[2] = a[5]; op.a[3] = rd32(a + 6); break;
      case 0x94: op.a[0] = a[0]; break;
      case 0x95: op.a[0] = a[0]; op.a[1] = rd16(a + 1); op.a[2] = a[3]; break;
    }
    return op;
  }
  if (c == 0x68) {
    // a RAM write of a data bank to a chip the player does not have
    flags_ |= SK_RAM_WRITE;
    return mk_wait(0);
  }
  // reserved commands and chips that are not played: skipped by their length
  return mk_wait(0);
}

uint32_t Cursor::ticks_to_samples(uint32_t ticks) {
  const uint64_t acc = rem_ + (uint64_t)ticks * SAMPLE_RATE * s_->s98_num;
  const uint64_t samples = acc / s_->s98_den;
  rem_ = acc % s_->s98_den;
  return samples > 0xffffffffu ? 0xffffffffu : (uint32_t)samples;
}

Op Cursor::next_s98() {
  const Song &s = *s_;
  if (pos_ >= s.end) return mk(OP_END);
  const unsigned c = s.data[pos_];
  if (c == 0xfd) return mk(OP_END);
  if (c == 0xff) {
    pos_++;
    return mk_wait(ticks_to_samples(1));
  }
  if (c == 0xfe) {
    size_t p = pos_ + 1;
    uint64_t v = 0;
    int shift = 0;
    for (;;) {
      if (p >= s.end || shift > 28) {
        if (p < s.end) bad_ = true;  // a number longer than five bytes
        return mk(OP_END);
      }
      const unsigned b = s.data[p++];
      v |= (uint64_t)(b & 0x7f) << shift;
      shift += 7;
      if (!(b & 0x80)) break;
    }
    pos_ = p;
    v += 2;
    if (v > (1u << 20)) {
      bad_ = true;
      return mk(OP_END);
    }
    return mk_wait(ticks_to_samples((uint32_t)v));
  }
  if (s.end - pos_ < 3) return mk(OP_END);
  const unsigned dev = c >> 1, port = c & 1;
  const unsigned reg = s.data[pos_ + 1], val = s.data[pos_ + 2];
  pos_ += 3;
  if (dev >= (unsigned)s.s98_ndev || s.s98_dev[dev] < 0) return mk_wait(0);
  // the DCSG's register 0 is the data port and its register 1 the Game Gear's stereo (the normal and extend commands are not told apart)
  if (s.chips[s.s98_dev[dev]].type == T_SN76489) return mk_write(s.s98_dev[dev], reg == 1 ? 1 : 0, 0, val);
  return mk_write(s.s98_dev[dev], port, reg, val);
}

// The number of writes to the YM2612's DAC (register 0x2a) from here to the end of the frame.
uint32_t Cursor::gym_count_dac() const {
  const Song &s = *s_;
  size_t p = pos_;
  uint32_t n = 0;
  while (p < s.end) {
    const unsigned c = s.data[p];
    if (c == 0) break;
    if (c == 1 || c == 2) {
      if (s.end - p < 3) break;
      if (c == 1 && s.data[p + 1] == 0x2a) n++;
      p += 3;
    } else if (c == 3) {
      p += 2;
    } else {
      break;
    }
  }
  return n;
}

// A GYM frame is 1/60 s and the writes in it are at no time of their own: the DAC's samples, a few hundred a frame, would all land at one instant and
// only the last would be heard. They are spread over the frame (the other writes are made where they are, before the sample they came with).
Op Cursor::next_gym() {
  const Song &s = *s_;
  if (pos_ >= s.end) return mk(OP_END);
  const unsigned c = s.data[pos_];
  switch (c) {
    case 0: {
      pos_++;
      frames_++;
      const uint32_t frame = SAMPLE_RATE / 60;
      const uint32_t wait = gym_spent_ < frame ? frame - gym_spent_ : 0;
      gym_spent_ = 0;
      gym_dac_ = 0;
      return mk_wait(wait);
    }
    case 1: case 2: {
      if (s.end - pos_ < 3) return mk(OP_END);
      const unsigned reg = s.data[pos_ + 1], val = s.data[pos_ + 2];
      const bool dac = c == 1 && reg == 0x2a;
      if (dac && gym_dac_ == 0) {
        const uint32_t n = gym_count_dac();
        gym_gap_ = n > 1 ? (SAMPLE_RATE / 60) / n : 0;
        gym_dac_ = n;
      }
      pos_ += 3;
      const Op w = mk_write(s.chip_of[T_YM2612][0], c - 1, reg, val);
      if (dac && gym_gap_ > 0 && gym_dac_ > 1) {
        push(mk_wait(gym_gap_));
        gym_spent_ += gym_gap_;
      }
      if (dac && gym_dac_ > 0) gym_dac_--;
      return w;
    }
    case 3:
      if (s.end - pos_ < 2) return mk(OP_END);
      pos_ += 2;
      return mk_write(s.chip_of[T_SN76489][0], 0, 0, s.data[pos_ - 1]);
    default:
      bad_ = true;
      return mk(OP_END);
  }
}

Op Cursor::next_dro() {
  const Song &s = *s_;
  for (;;) {
    if (pos_ >= s.end) return mk(OP_END);
    unsigned reg, val;
    if (s.version == 1) {
      const unsigned c = s.data[pos_];
      if (c == 0x00) {
        if (s.end - pos_ < 2) return mk(OP_END);
        const uint32_t ms = (uint32_t)s.data[pos_ + 1] + 1;
        pos_ += 2;
        const uint64_t acc = rem_ + (uint64_t)ms * 441;
        rem_ = acc % 10;
        return mk_wait((uint32_t)(acc / 10));
      }
      if (c == 0x01) {
        if (s.end - pos_ < 3) return mk(OP_END);
        const uint32_t ms = rd16(s.data + pos_ + 1) + 1;
        pos_ += 3;
        const uint64_t acc = rem_ + (uint64_t)ms * 441;
        rem_ = acc % 10;
        return mk_wait((uint32_t)(acc / 10));
      }
      if (c == 0x02 || c == 0x03) {
        dro_sel_ = (uint8_t)(c - 2);
        pos_++;
        continue;
      }
      if (c == 0x04) {
        if (s.end - pos_ < 3) return mk(OP_END);
        reg = s.data[pos_ + 1];
        val = s.data[pos_ + 2];
        pos_ += 3;
      } else {
        if (s.end - pos_ < 2) return mk(OP_END);
        reg = c;
        val = s.data[pos_ + 1];
        pos_ += 2;
      }
    } else {
      if (s.end - pos_ < 2) return mk(OP_END);
      const unsigned code = s.data[pos_];
      val = s.data[pos_ + 1];
      pos_ += 2;
      if (code == s.dro_short || code == s.dro_long) {
        const uint32_t ms = code == s.dro_short ? val + 1 : (val + 1) << 8;
        const uint64_t acc = rem_ + (uint64_t)ms * 441;
        rem_ = acc % 10;
        return mk_wait((uint32_t)(acc / 10));
      }
      if ((code & 0x7f) >= s.dro_codemap_len) continue;
      reg = s.dro_codemap[code & 0x7f];
      dro_sel_ = (uint8_t)(code >> 7);
    }
    // the chip: dual OPL2 has two; OPL3's second register set is a port; OPL2 has one (a write to a second chip is for no chip)
    if (s.dro_hw == 2) {
      const int chip = s.chip_of[T_YMF262][0];
      return mk_write(chip, dro_sel_, reg, val);
    }
    const int chip = s.chip_of[T_YM3812][s.dro_hw == 1 ? dro_sel_ : 0];
    if (s.dro_hw == 0 && dro_sel_ != 0) continue;
    return mk_write(chip, 0, reg, val);
  }
}

}  // namespace vgm
