import {
  protoOf180f3jzyo7rfj as protoOf,
  initMetadataForCompanion1wyw17z38v6ac as initMetadataForCompanion,
  THROW_CCE2g6jy02ryeudk as THROW_CCE,
  initMetadataForObject1cxne3s9w65el as initMetadataForObject,
  VOID7hggqo3abtya as VOID,
  Unit_instance104q5opgivhr8 as Unit_instance,
  objectCreate1ve4bgxiu4x98 as objectCreate,
  initMetadataForClassbxx6q50dy2s7 as initMetadataForClass,
  Long2qws0ah9gnpki as Long,
  getStringHashCode26igk1bx568vk as getStringHashCode,
  LazyThreadSafetyMode_PUBLICATION_getInstance2x9bac6dffafm as LazyThreadSafetyMode_PUBLICATION_getInstance,
  lazy1261dae0bgscp as lazy,
  emptyList1g2z5xcrvp2zy as emptyList,
  equals2au1ep9vhcato as equals,
  toString1pkumu07cwy4m as toString,
  hashCodeq5arwsb9dgti as hashCode,
  getBooleanHashCode1bbj3u6b3v0a7 as getBooleanHashCode,
  getNumberHashCode2l4nbdcihl25f as getNumberHashCode,
} from './kotlin-kotlin-stdlib.mjs';
import {
  PluginGeneratedSerialDescriptorqdzeg5asqhfg as PluginGeneratedSerialDescriptor,
  UnknownFieldException_init_$Create$1mnsp66c6fnup as UnknownFieldException_init_$Create$,
  IntSerializer_getInstance9scrtcljaiv6 as IntSerializer_getInstance,
  typeParametersSerializers2likxjr48tr7y as typeParametersSerializers,
  GeneratedSerializer1f7t7hssdd2ws as GeneratedSerializer,
  throwMissingFieldException2cmke0v3ynf14 as throwMissingFieldException,
  StringSerializer_getInstance1k1oz5j50sfik as StringSerializer_getInstance,
  LongSerializer_getInstance3iic24guzegu7 as LongSerializer_getInstance,
  get_nullable197rfua9r7fsz as get_nullable,
  ArrayListSerializer7k5wnrulb3y6 as ArrayListSerializer,
  DoubleSerializer_getInstance2avi1jm48x8le as DoubleSerializer_getInstance,
  BooleanSerializer_getInstancet3wtk7fl7i4f as BooleanSerializer_getInstance,
} from './kotlinx-serialization-kotlinx-serialization-core-js-ir.mjs';
//region block: imports
var imul = Math.imul;
//endregion
//region block: pre-declaration
initMetadataForCompanion(Companion);
initMetadataForObject($serializer, '$serializer', VOID, VOID, [GeneratedSerializer]);
initMetadataForClass(Document, 'Document', VOID, VOID, VOID, VOID, VOID, {0: $serializer_getInstance});
initMetadataForCompanion(Companion_0);
initMetadataForObject($serializer_0, '$serializer', VOID, VOID, [GeneratedSerializer]);
initMetadataForClass(Note, 'Note', VOID, VOID, VOID, VOID, VOID, {0: $serializer_getInstance_0});
initMetadataForCompanion(Companion_1);
initMetadataForObject($serializer_1, '$serializer', VOID, VOID, [GeneratedSerializer]);
initMetadataForClass(Pitch, 'Pitch', Pitch, VOID, VOID, VOID, VOID, {0: $serializer_getInstance_1});
initMetadataForCompanion(Companion_2);
initMetadataForObject($serializer_2, '$serializer', VOID, VOID, [GeneratedSerializer]);
initMetadataForClass(Project, 'Project', VOID, VOID, VOID, VOID, VOID, {0: $serializer_getInstance_2});
initMetadataForCompanion(Companion_3);
initMetadataForObject($serializer_3, '$serializer', VOID, VOID, [GeneratedSerializer]);
initMetadataForClass(Tempo, 'Tempo', VOID, VOID, VOID, VOID, VOID, {0: $serializer_getInstance_3});
initMetadataForCompanion(Companion_4);
initMetadataForObject($serializer_4, '$serializer', VOID, VOID, [GeneratedSerializer]);
initMetadataForClass(TimeSignature, 'TimeSignature', VOID, VOID, VOID, VOID, VOID, {0: $serializer_getInstance_4});
initMetadataForCompanion(Companion_5);
initMetadataForObject($serializer_5, '$serializer', VOID, VOID, [GeneratedSerializer]);
initMetadataForClass(Track, 'Track', VOID, VOID, VOID, VOID, VOID, {0: $serializer_getInstance_5});
//endregion
function Companion() {
}
protoOf(Companion).l18 = function () {
  return $serializer_getInstance();
};
var Companion_instance;
function Companion_getInstance() {
  return Companion_instance;
}
function $serializer() {
  $serializer_instance = this;
  var tmp0_serialDesc = new PluginGeneratedSerialDescriptor('com.sdercolin.utaformatix.data.Document', this, 2);
  tmp0_serialDesc.ix('formatVersion', false);
  tmp0_serialDesc.ix('project', false);
  this.m1g_1 = tmp0_serialDesc;
}
protoOf($serializer).n1g = function (encoder, value) {
  var tmp0_desc = this.m1g_1;
  var tmp1_output = encoder.dq(tmp0_desc);
  tmp1_output.mr(tmp0_desc, 0, value.o1g_1);
  tmp1_output.tr(tmp0_desc, 1, $serializer_getInstance_2(), value.p1g_1);
  tmp1_output.eq(tmp0_desc);
};
protoOf($serializer).hn = function (encoder, value) {
  return this.n1g(encoder, value instanceof Document ? value : THROW_CCE());
};
protoOf($serializer).in = function (decoder) {
  var tmp0_desc = this.m1g_1;
  var tmp1_flag = true;
  var tmp2_index = 0;
  var tmp3_bitMask0 = 0;
  var tmp4_local0 = 0;
  var tmp5_local1 = null;
  var tmp6_input = decoder.dq(tmp0_desc);
  if (tmp6_input.tq()) {
    tmp4_local0 = tmp6_input.iq(tmp0_desc, 0);
    tmp3_bitMask0 = tmp3_bitMask0 | 1;
    tmp5_local1 = tmp6_input.pq(tmp0_desc, 1, $serializer_getInstance_2(), tmp5_local1);
    tmp3_bitMask0 = tmp3_bitMask0 | 2;
  } else
    while (tmp1_flag) {
      tmp2_index = tmp6_input.uq(tmp0_desc);
      switch (tmp2_index) {
        case -1:
          tmp1_flag = false;
          break;
        case 0:
          tmp4_local0 = tmp6_input.iq(tmp0_desc, 0);
          tmp3_bitMask0 = tmp3_bitMask0 | 1;
          break;
        case 1:
          tmp5_local1 = tmp6_input.pq(tmp0_desc, 1, $serializer_getInstance_2(), tmp5_local1);
          tmp3_bitMask0 = tmp3_bitMask0 | 2;
          break;
        default:
          throw UnknownFieldException_init_$Create$(tmp2_index);
      }
    }
  tmp6_input.eq(tmp0_desc);
  return Document_init_$Create$(tmp3_bitMask0, tmp4_local0, tmp5_local1, null);
};
protoOf($serializer).gn = function () {
  return this.m1g_1;
};
protoOf($serializer).kx = function () {
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  return [IntSerializer_getInstance(), $serializer_getInstance_2()];
};
var $serializer_instance;
function $serializer_getInstance() {
  if ($serializer_instance == null)
    new $serializer();
  return $serializer_instance;
}
function Document_init_$Init$(seen0, formatVersion, project, serializationConstructorMarker, $this) {
  if (!(3 === (3 & seen0))) {
    throwMissingFieldException(seen0, 3, $serializer_getInstance().m1g_1);
  }
  $this.o1g_1 = formatVersion;
  $this.p1g_1 = project;
  return $this;
}
function Document_init_$Create$(seen0, formatVersion, project, serializationConstructorMarker) {
  return Document_init_$Init$(seen0, formatVersion, project, serializationConstructorMarker, objectCreate(protoOf(Document)));
}
function Document(formatVersion, project) {
  this.o1g_1 = formatVersion;
  this.p1g_1 = project;
}
protoOf(Document).toString = function () {
  return 'Document(formatVersion=' + this.o1g_1 + ', project=' + this.p1g_1.toString() + ')';
};
protoOf(Document).hashCode = function () {
  var result = this.o1g_1;
  result = imul(result, 31) + this.p1g_1.hashCode() | 0;
  return result;
};
protoOf(Document).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof Document))
    return false;
  var tmp0_other_with_cast = other instanceof Document ? other : THROW_CCE();
  if (!(this.o1g_1 === tmp0_other_with_cast.o1g_1))
    return false;
  if (!this.p1g_1.equals(tmp0_other_with_cast.p1g_1))
    return false;
  return true;
};
function Companion_0() {
}
var Companion_instance_0;
function Companion_getInstance_0() {
  return Companion_instance_0;
}
function $serializer_0() {
  $serializer_instance_0 = this;
  var tmp0_serialDesc = new PluginGeneratedSerialDescriptor('com.sdercolin.utaformatix.data.Note', this, 5);
  tmp0_serialDesc.ix('key', false);
  tmp0_serialDesc.ix('tickOn', false);
  tmp0_serialDesc.ix('tickOff', false);
  tmp0_serialDesc.ix('lyric', true);
  tmp0_serialDesc.ix('phoneme', true);
  this.q1g_1 = tmp0_serialDesc;
}
protoOf($serializer_0).r1g = function (encoder, value) {
  var tmp0_desc = this.q1g_1;
  var tmp1_output = encoder.dq(tmp0_desc);
  tmp1_output.mr(tmp0_desc, 0, value.s1g_1);
  tmp1_output.nr(tmp0_desc, 1, value.t1g_1);
  tmp1_output.nr(tmp0_desc, 2, value.u1g_1);
  if (tmp1_output.zr(tmp0_desc, 3) ? true : !(value.v1g_1 === '')) {
    tmp1_output.rr(tmp0_desc, 3, value.v1g_1);
  }
  if (tmp1_output.zr(tmp0_desc, 4) ? true : !(value.w1g_1 == null)) {
    tmp1_output.vr(tmp0_desc, 4, StringSerializer_getInstance(), value.w1g_1);
  }
  tmp1_output.eq(tmp0_desc);
};
protoOf($serializer_0).hn = function (encoder, value) {
  return this.r1g(encoder, value instanceof Note ? value : THROW_CCE());
};
protoOf($serializer_0).in = function (decoder) {
  var tmp0_desc = this.q1g_1;
  var tmp1_flag = true;
  var tmp2_index = 0;
  var tmp3_bitMask0 = 0;
  var tmp4_local0 = 0;
  var tmp5_local1 = new Long(0, 0);
  var tmp6_local2 = new Long(0, 0);
  var tmp7_local3 = null;
  var tmp8_local4 = null;
  var tmp9_input = decoder.dq(tmp0_desc);
  if (tmp9_input.tq()) {
    tmp4_local0 = tmp9_input.iq(tmp0_desc, 0);
    tmp3_bitMask0 = tmp3_bitMask0 | 1;
    tmp5_local1 = tmp9_input.jq(tmp0_desc, 1);
    tmp3_bitMask0 = tmp3_bitMask0 | 2;
    tmp6_local2 = tmp9_input.jq(tmp0_desc, 2);
    tmp3_bitMask0 = tmp3_bitMask0 | 4;
    tmp7_local3 = tmp9_input.nq(tmp0_desc, 3);
    tmp3_bitMask0 = tmp3_bitMask0 | 8;
    tmp8_local4 = tmp9_input.rq(tmp0_desc, 4, StringSerializer_getInstance(), tmp8_local4);
    tmp3_bitMask0 = tmp3_bitMask0 | 16;
  } else
    while (tmp1_flag) {
      tmp2_index = tmp9_input.uq(tmp0_desc);
      switch (tmp2_index) {
        case -1:
          tmp1_flag = false;
          break;
        case 0:
          tmp4_local0 = tmp9_input.iq(tmp0_desc, 0);
          tmp3_bitMask0 = tmp3_bitMask0 | 1;
          break;
        case 1:
          tmp5_local1 = tmp9_input.jq(tmp0_desc, 1);
          tmp3_bitMask0 = tmp3_bitMask0 | 2;
          break;
        case 2:
          tmp6_local2 = tmp9_input.jq(tmp0_desc, 2);
          tmp3_bitMask0 = tmp3_bitMask0 | 4;
          break;
        case 3:
          tmp7_local3 = tmp9_input.nq(tmp0_desc, 3);
          tmp3_bitMask0 = tmp3_bitMask0 | 8;
          break;
        case 4:
          tmp8_local4 = tmp9_input.rq(tmp0_desc, 4, StringSerializer_getInstance(), tmp8_local4);
          tmp3_bitMask0 = tmp3_bitMask0 | 16;
          break;
        default:
          throw UnknownFieldException_init_$Create$(tmp2_index);
      }
    }
  tmp9_input.eq(tmp0_desc);
  return Note_init_$Create$(tmp3_bitMask0, tmp4_local0, tmp5_local1, tmp6_local2, tmp7_local3, tmp8_local4, null);
};
protoOf($serializer_0).gn = function () {
  return this.q1g_1;
};
protoOf($serializer_0).kx = function () {
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  return [IntSerializer_getInstance(), LongSerializer_getInstance(), LongSerializer_getInstance(), StringSerializer_getInstance(), get_nullable(StringSerializer_getInstance())];
};
var $serializer_instance_0;
function $serializer_getInstance_0() {
  if ($serializer_instance_0 == null)
    new $serializer_0();
  return $serializer_instance_0;
}
function Note_init_$Init$(seen0, key, tickOn, tickOff, lyric, phoneme, serializationConstructorMarker, $this) {
  if (!(7 === (7 & seen0))) {
    throwMissingFieldException(seen0, 7, $serializer_getInstance_0().q1g_1);
  }
  $this.s1g_1 = key;
  $this.t1g_1 = tickOn;
  $this.u1g_1 = tickOff;
  if (0 === (seen0 & 8))
    $this.v1g_1 = '';
  else
    $this.v1g_1 = lyric;
  if (0 === (seen0 & 16))
    $this.w1g_1 = null;
  else
    $this.w1g_1 = phoneme;
  return $this;
}
function Note_init_$Create$(seen0, key, tickOn, tickOff, lyric, phoneme, serializationConstructorMarker) {
  return Note_init_$Init$(seen0, key, tickOn, tickOff, lyric, phoneme, serializationConstructorMarker, objectCreate(protoOf(Note)));
}
function Note(key, tickOn, tickOff, lyric, phoneme) {
  lyric = lyric === VOID ? '' : lyric;
  phoneme = phoneme === VOID ? null : phoneme;
  this.s1g_1 = key;
  this.t1g_1 = tickOn;
  this.u1g_1 = tickOff;
  this.v1g_1 = lyric;
  this.w1g_1 = phoneme;
}
protoOf(Note).toString = function () {
  return 'Note(key=' + this.s1g_1 + ', tickOn=' + this.t1g_1.toString() + ', tickOff=' + this.u1g_1.toString() + ', lyric=' + this.v1g_1 + ', phoneme=' + this.w1g_1 + ')';
};
protoOf(Note).hashCode = function () {
  var result = this.s1g_1;
  result = imul(result, 31) + this.t1g_1.hashCode() | 0;
  result = imul(result, 31) + this.u1g_1.hashCode() | 0;
  result = imul(result, 31) + getStringHashCode(this.v1g_1) | 0;
  result = imul(result, 31) + (this.w1g_1 == null ? 0 : getStringHashCode(this.w1g_1)) | 0;
  return result;
};
protoOf(Note).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof Note))
    return false;
  var tmp0_other_with_cast = other instanceof Note ? other : THROW_CCE();
  if (!(this.s1g_1 === tmp0_other_with_cast.s1g_1))
    return false;
  if (!this.t1g_1.equals(tmp0_other_with_cast.t1g_1))
    return false;
  if (!this.u1g_1.equals(tmp0_other_with_cast.u1g_1))
    return false;
  if (!(this.v1g_1 === tmp0_other_with_cast.v1g_1))
    return false;
  if (!(this.w1g_1 == tmp0_other_with_cast.w1g_1))
    return false;
  return true;
};
function Pitch$Companion$$childSerializers$_anonymous__e5ypt6() {
  return new ArrayListSerializer(LongSerializer_getInstance());
}
function Pitch$Companion$$childSerializers$_anonymous__e5ypt6_0() {
  return new ArrayListSerializer(get_nullable(DoubleSerializer_getInstance()));
}
function Companion_1() {
  Companion_instance_1 = this;
  var tmp = this;
  var tmp_0 = LazyThreadSafetyMode_PUBLICATION_getInstance();
  var tmp_1 = lazy(tmp_0, Pitch$Companion$$childSerializers$_anonymous__e5ypt6);
  var tmp_2 = LazyThreadSafetyMode_PUBLICATION_getInstance();
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  tmp.x1g_1 = [tmp_1, lazy(tmp_2, Pitch$Companion$$childSerializers$_anonymous__e5ypt6_0), null];
}
var Companion_instance_1;
function Companion_getInstance_1() {
  if (Companion_instance_1 == null)
    new Companion_1();
  return Companion_instance_1;
}
function $serializer_1() {
  $serializer_instance_1 = this;
  var tmp0_serialDesc = new PluginGeneratedSerialDescriptor('com.sdercolin.utaformatix.data.Pitch', this, 3);
  tmp0_serialDesc.ix('ticks', true);
  tmp0_serialDesc.ix('values', true);
  tmp0_serialDesc.ix('isAbsolute', true);
  this.y1g_1 = tmp0_serialDesc;
}
protoOf($serializer_1).z1g = function (encoder, value) {
  var tmp0_desc = this.y1g_1;
  var tmp1_output = encoder.dq(tmp0_desc);
  var tmp2_cached = Companion_getInstance_1().x1g_1;
  if (tmp1_output.zr(tmp0_desc, 0) ? true : !equals(value.a1h_1, emptyList())) {
    tmp1_output.tr(tmp0_desc, 0, tmp2_cached[0].w(), value.a1h_1);
  }
  if (tmp1_output.zr(tmp0_desc, 1) ? true : !equals(value.b1h_1, emptyList())) {
    tmp1_output.tr(tmp0_desc, 1, tmp2_cached[1].w(), value.b1h_1);
  }
  if (tmp1_output.zr(tmp0_desc, 2) ? true : !(value.c1h_1 === false)) {
    tmp1_output.jr(tmp0_desc, 2, value.c1h_1);
  }
  tmp1_output.eq(tmp0_desc);
};
protoOf($serializer_1).hn = function (encoder, value) {
  return this.z1g(encoder, value instanceof Pitch ? value : THROW_CCE());
};
protoOf($serializer_1).in = function (decoder) {
  var tmp0_desc = this.y1g_1;
  var tmp1_flag = true;
  var tmp2_index = 0;
  var tmp3_bitMask0 = 0;
  var tmp4_local0 = null;
  var tmp5_local1 = null;
  var tmp6_local2 = false;
  var tmp7_input = decoder.dq(tmp0_desc);
  var tmp8_cached = Companion_getInstance_1().x1g_1;
  if (tmp7_input.tq()) {
    tmp4_local0 = tmp7_input.pq(tmp0_desc, 0, tmp8_cached[0].w(), tmp4_local0);
    tmp3_bitMask0 = tmp3_bitMask0 | 1;
    tmp5_local1 = tmp7_input.pq(tmp0_desc, 1, tmp8_cached[1].w(), tmp5_local1);
    tmp3_bitMask0 = tmp3_bitMask0 | 2;
    tmp6_local2 = tmp7_input.fq(tmp0_desc, 2);
    tmp3_bitMask0 = tmp3_bitMask0 | 4;
  } else
    while (tmp1_flag) {
      tmp2_index = tmp7_input.uq(tmp0_desc);
      switch (tmp2_index) {
        case -1:
          tmp1_flag = false;
          break;
        case 0:
          tmp4_local0 = tmp7_input.pq(tmp0_desc, 0, tmp8_cached[0].w(), tmp4_local0);
          tmp3_bitMask0 = tmp3_bitMask0 | 1;
          break;
        case 1:
          tmp5_local1 = tmp7_input.pq(tmp0_desc, 1, tmp8_cached[1].w(), tmp5_local1);
          tmp3_bitMask0 = tmp3_bitMask0 | 2;
          break;
        case 2:
          tmp6_local2 = tmp7_input.fq(tmp0_desc, 2);
          tmp3_bitMask0 = tmp3_bitMask0 | 4;
          break;
        default:
          throw UnknownFieldException_init_$Create$(tmp2_index);
      }
    }
  tmp7_input.eq(tmp0_desc);
  return Pitch_init_$Create$(tmp3_bitMask0, tmp4_local0, tmp5_local1, tmp6_local2, null);
};
protoOf($serializer_1).gn = function () {
  return this.y1g_1;
};
protoOf($serializer_1).kx = function () {
  var tmp0_cached = Companion_getInstance_1().x1g_1;
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  return [tmp0_cached[0].w(), tmp0_cached[1].w(), BooleanSerializer_getInstance()];
};
var $serializer_instance_1;
function $serializer_getInstance_1() {
  if ($serializer_instance_1 == null)
    new $serializer_1();
  return $serializer_instance_1;
}
function Pitch_init_$Init$(seen0, ticks, values, isAbsolute, serializationConstructorMarker, $this) {
  if (!(0 === (0 & seen0))) {
    throwMissingFieldException(seen0, 0, $serializer_getInstance_1().y1g_1);
  }
  if (0 === (seen0 & 1))
    $this.a1h_1 = emptyList();
  else
    $this.a1h_1 = ticks;
  if (0 === (seen0 & 2))
    $this.b1h_1 = emptyList();
  else
    $this.b1h_1 = values;
  if (0 === (seen0 & 4))
    $this.c1h_1 = false;
  else
    $this.c1h_1 = isAbsolute;
  return $this;
}
function Pitch_init_$Create$(seen0, ticks, values, isAbsolute, serializationConstructorMarker) {
  return Pitch_init_$Init$(seen0, ticks, values, isAbsolute, serializationConstructorMarker, objectCreate(protoOf(Pitch)));
}
function Pitch(ticks, values, isAbsolute) {
  Companion_getInstance_1();
  ticks = ticks === VOID ? emptyList() : ticks;
  values = values === VOID ? emptyList() : values;
  isAbsolute = isAbsolute === VOID ? false : isAbsolute;
  this.a1h_1 = ticks;
  this.b1h_1 = values;
  this.c1h_1 = isAbsolute;
}
protoOf(Pitch).toString = function () {
  return 'Pitch(ticks=' + toString(this.a1h_1) + ', values=' + toString(this.b1h_1) + ', isAbsolute=' + this.c1h_1 + ')';
};
protoOf(Pitch).hashCode = function () {
  var result = hashCode(this.a1h_1);
  result = imul(result, 31) + hashCode(this.b1h_1) | 0;
  result = imul(result, 31) + getBooleanHashCode(this.c1h_1) | 0;
  return result;
};
protoOf(Pitch).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof Pitch))
    return false;
  var tmp0_other_with_cast = other instanceof Pitch ? other : THROW_CCE();
  if (!equals(this.a1h_1, tmp0_other_with_cast.a1h_1))
    return false;
  if (!equals(this.b1h_1, tmp0_other_with_cast.b1h_1))
    return false;
  if (!(this.c1h_1 === tmp0_other_with_cast.c1h_1))
    return false;
  return true;
};
function Project$Companion$$childSerializers$_anonymous__hx2clt() {
  return new ArrayListSerializer($serializer_getInstance_5());
}
function Project$Companion$$childSerializers$_anonymous__hx2clt_0() {
  return new ArrayListSerializer($serializer_getInstance_4());
}
function Project$Companion$$childSerializers$_anonymous__hx2clt_1() {
  return new ArrayListSerializer($serializer_getInstance_3());
}
function Companion_2() {
  Companion_instance_2 = this;
  var tmp = this;
  var tmp_0 = LazyThreadSafetyMode_PUBLICATION_getInstance();
  var tmp_1 = lazy(tmp_0, Project$Companion$$childSerializers$_anonymous__hx2clt);
  var tmp_2 = LazyThreadSafetyMode_PUBLICATION_getInstance();
  var tmp_3 = lazy(tmp_2, Project$Companion$$childSerializers$_anonymous__hx2clt_0);
  var tmp_4 = LazyThreadSafetyMode_PUBLICATION_getInstance();
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  tmp.d1h_1 = [null, tmp_1, tmp_3, lazy(tmp_4, Project$Companion$$childSerializers$_anonymous__hx2clt_1), null];
}
var Companion_instance_2;
function Companion_getInstance_2() {
  if (Companion_instance_2 == null)
    new Companion_2();
  return Companion_instance_2;
}
function $serializer_2() {
  $serializer_instance_2 = this;
  var tmp0_serialDesc = new PluginGeneratedSerialDescriptor('com.sdercolin.utaformatix.data.Project', this, 5);
  tmp0_serialDesc.ix('name', false);
  tmp0_serialDesc.ix('tracks', true);
  tmp0_serialDesc.ix('timeSignatures', false);
  tmp0_serialDesc.ix('tempos', false);
  tmp0_serialDesc.ix('measurePrefix', true);
  this.e1h_1 = tmp0_serialDesc;
}
protoOf($serializer_2).f1h = function (encoder, value) {
  var tmp0_desc = this.e1h_1;
  var tmp1_output = encoder.dq(tmp0_desc);
  var tmp2_cached = Companion_getInstance_2().d1h_1;
  tmp1_output.rr(tmp0_desc, 0, value.g1h_1);
  if (tmp1_output.zr(tmp0_desc, 1) ? true : !equals(value.h1h_1, emptyList())) {
    tmp1_output.tr(tmp0_desc, 1, tmp2_cached[1].w(), value.h1h_1);
  }
  tmp1_output.tr(tmp0_desc, 2, tmp2_cached[2].w(), value.i1h_1);
  tmp1_output.tr(tmp0_desc, 3, tmp2_cached[3].w(), value.j1h_1);
  if (tmp1_output.zr(tmp0_desc, 4) ? true : !(value.k1h_1 === 0)) {
    tmp1_output.mr(tmp0_desc, 4, value.k1h_1);
  }
  tmp1_output.eq(tmp0_desc);
};
protoOf($serializer_2).hn = function (encoder, value) {
  return this.f1h(encoder, value instanceof Project ? value : THROW_CCE());
};
protoOf($serializer_2).in = function (decoder) {
  var tmp0_desc = this.e1h_1;
  var tmp1_flag = true;
  var tmp2_index = 0;
  var tmp3_bitMask0 = 0;
  var tmp4_local0 = null;
  var tmp5_local1 = null;
  var tmp6_local2 = null;
  var tmp7_local3 = null;
  var tmp8_local4 = 0;
  var tmp9_input = decoder.dq(tmp0_desc);
  var tmp10_cached = Companion_getInstance_2().d1h_1;
  if (tmp9_input.tq()) {
    tmp4_local0 = tmp9_input.nq(tmp0_desc, 0);
    tmp3_bitMask0 = tmp3_bitMask0 | 1;
    tmp5_local1 = tmp9_input.pq(tmp0_desc, 1, tmp10_cached[1].w(), tmp5_local1);
    tmp3_bitMask0 = tmp3_bitMask0 | 2;
    tmp6_local2 = tmp9_input.pq(tmp0_desc, 2, tmp10_cached[2].w(), tmp6_local2);
    tmp3_bitMask0 = tmp3_bitMask0 | 4;
    tmp7_local3 = tmp9_input.pq(tmp0_desc, 3, tmp10_cached[3].w(), tmp7_local3);
    tmp3_bitMask0 = tmp3_bitMask0 | 8;
    tmp8_local4 = tmp9_input.iq(tmp0_desc, 4);
    tmp3_bitMask0 = tmp3_bitMask0 | 16;
  } else
    while (tmp1_flag) {
      tmp2_index = tmp9_input.uq(tmp0_desc);
      switch (tmp2_index) {
        case -1:
          tmp1_flag = false;
          break;
        case 0:
          tmp4_local0 = tmp9_input.nq(tmp0_desc, 0);
          tmp3_bitMask0 = tmp3_bitMask0 | 1;
          break;
        case 1:
          tmp5_local1 = tmp9_input.pq(tmp0_desc, 1, tmp10_cached[1].w(), tmp5_local1);
          tmp3_bitMask0 = tmp3_bitMask0 | 2;
          break;
        case 2:
          tmp6_local2 = tmp9_input.pq(tmp0_desc, 2, tmp10_cached[2].w(), tmp6_local2);
          tmp3_bitMask0 = tmp3_bitMask0 | 4;
          break;
        case 3:
          tmp7_local3 = tmp9_input.pq(tmp0_desc, 3, tmp10_cached[3].w(), tmp7_local3);
          tmp3_bitMask0 = tmp3_bitMask0 | 8;
          break;
        case 4:
          tmp8_local4 = tmp9_input.iq(tmp0_desc, 4);
          tmp3_bitMask0 = tmp3_bitMask0 | 16;
          break;
        default:
          throw UnknownFieldException_init_$Create$(tmp2_index);
      }
    }
  tmp9_input.eq(tmp0_desc);
  return Project_init_$Create$(tmp3_bitMask0, tmp4_local0, tmp5_local1, tmp6_local2, tmp7_local3, tmp8_local4, null);
};
protoOf($serializer_2).gn = function () {
  return this.e1h_1;
};
protoOf($serializer_2).kx = function () {
  var tmp0_cached = Companion_getInstance_2().d1h_1;
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  return [StringSerializer_getInstance(), tmp0_cached[1].w(), tmp0_cached[2].w(), tmp0_cached[3].w(), IntSerializer_getInstance()];
};
var $serializer_instance_2;
function $serializer_getInstance_2() {
  if ($serializer_instance_2 == null)
    new $serializer_2();
  return $serializer_instance_2;
}
function Project_init_$Init$(seen0, name, tracks, timeSignatures, tempos, measurePrefix, serializationConstructorMarker, $this) {
  if (!(13 === (13 & seen0))) {
    throwMissingFieldException(seen0, 13, $serializer_getInstance_2().e1h_1);
  }
  $this.g1h_1 = name;
  if (0 === (seen0 & 2))
    $this.h1h_1 = emptyList();
  else
    $this.h1h_1 = tracks;
  $this.i1h_1 = timeSignatures;
  $this.j1h_1 = tempos;
  if (0 === (seen0 & 16))
    $this.k1h_1 = 0;
  else
    $this.k1h_1 = measurePrefix;
  return $this;
}
function Project_init_$Create$(seen0, name, tracks, timeSignatures, tempos, measurePrefix, serializationConstructorMarker) {
  return Project_init_$Init$(seen0, name, tracks, timeSignatures, tempos, measurePrefix, serializationConstructorMarker, objectCreate(protoOf(Project)));
}
function Project(name, tracks, timeSignatures, tempos, measurePrefix) {
  Companion_getInstance_2();
  tracks = tracks === VOID ? emptyList() : tracks;
  measurePrefix = measurePrefix === VOID ? 0 : measurePrefix;
  this.g1h_1 = name;
  this.h1h_1 = tracks;
  this.i1h_1 = timeSignatures;
  this.j1h_1 = tempos;
  this.k1h_1 = measurePrefix;
}
protoOf(Project).toString = function () {
  return 'Project(name=' + this.g1h_1 + ', tracks=' + toString(this.h1h_1) + ', timeSignatures=' + toString(this.i1h_1) + ', tempos=' + toString(this.j1h_1) + ', measurePrefix=' + this.k1h_1 + ')';
};
protoOf(Project).hashCode = function () {
  var result = getStringHashCode(this.g1h_1);
  result = imul(result, 31) + hashCode(this.h1h_1) | 0;
  result = imul(result, 31) + hashCode(this.i1h_1) | 0;
  result = imul(result, 31) + hashCode(this.j1h_1) | 0;
  result = imul(result, 31) + this.k1h_1 | 0;
  return result;
};
protoOf(Project).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof Project))
    return false;
  var tmp0_other_with_cast = other instanceof Project ? other : THROW_CCE();
  if (!(this.g1h_1 === tmp0_other_with_cast.g1h_1))
    return false;
  if (!equals(this.h1h_1, tmp0_other_with_cast.h1h_1))
    return false;
  if (!equals(this.i1h_1, tmp0_other_with_cast.i1h_1))
    return false;
  if (!equals(this.j1h_1, tmp0_other_with_cast.j1h_1))
    return false;
  if (!(this.k1h_1 === tmp0_other_with_cast.k1h_1))
    return false;
  return true;
};
function Companion_3() {
}
var Companion_instance_3;
function Companion_getInstance_3() {
  return Companion_instance_3;
}
function $serializer_3() {
  $serializer_instance_3 = this;
  var tmp0_serialDesc = new PluginGeneratedSerialDescriptor('com.sdercolin.utaformatix.data.Tempo', this, 2);
  tmp0_serialDesc.ix('tickPosition', false);
  tmp0_serialDesc.ix('bpm', false);
  this.l1h_1 = tmp0_serialDesc;
}
protoOf($serializer_3).m1h = function (encoder, value) {
  var tmp0_desc = this.l1h_1;
  var tmp1_output = encoder.dq(tmp0_desc);
  tmp1_output.nr(tmp0_desc, 0, value.n1h_1);
  tmp1_output.pr(tmp0_desc, 1, value.o1h_1);
  tmp1_output.eq(tmp0_desc);
};
protoOf($serializer_3).hn = function (encoder, value) {
  return this.m1h(encoder, value instanceof Tempo ? value : THROW_CCE());
};
protoOf($serializer_3).in = function (decoder) {
  var tmp0_desc = this.l1h_1;
  var tmp1_flag = true;
  var tmp2_index = 0;
  var tmp3_bitMask0 = 0;
  var tmp4_local0 = new Long(0, 0);
  var tmp5_local1 = 0.0;
  var tmp6_input = decoder.dq(tmp0_desc);
  if (tmp6_input.tq()) {
    tmp4_local0 = tmp6_input.jq(tmp0_desc, 0);
    tmp3_bitMask0 = tmp3_bitMask0 | 1;
    tmp5_local1 = tmp6_input.lq(tmp0_desc, 1);
    tmp3_bitMask0 = tmp3_bitMask0 | 2;
  } else
    while (tmp1_flag) {
      tmp2_index = tmp6_input.uq(tmp0_desc);
      switch (tmp2_index) {
        case -1:
          tmp1_flag = false;
          break;
        case 0:
          tmp4_local0 = tmp6_input.jq(tmp0_desc, 0);
          tmp3_bitMask0 = tmp3_bitMask0 | 1;
          break;
        case 1:
          tmp5_local1 = tmp6_input.lq(tmp0_desc, 1);
          tmp3_bitMask0 = tmp3_bitMask0 | 2;
          break;
        default:
          throw UnknownFieldException_init_$Create$(tmp2_index);
      }
    }
  tmp6_input.eq(tmp0_desc);
  return Tempo_init_$Create$(tmp3_bitMask0, tmp4_local0, tmp5_local1, null);
};
protoOf($serializer_3).gn = function () {
  return this.l1h_1;
};
protoOf($serializer_3).kx = function () {
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  return [LongSerializer_getInstance(), DoubleSerializer_getInstance()];
};
var $serializer_instance_3;
function $serializer_getInstance_3() {
  if ($serializer_instance_3 == null)
    new $serializer_3();
  return $serializer_instance_3;
}
function Tempo_init_$Init$(seen0, tickPosition, bpm, serializationConstructorMarker, $this) {
  if (!(3 === (3 & seen0))) {
    throwMissingFieldException(seen0, 3, $serializer_getInstance_3().l1h_1);
  }
  $this.n1h_1 = tickPosition;
  $this.o1h_1 = bpm;
  return $this;
}
function Tempo_init_$Create$(seen0, tickPosition, bpm, serializationConstructorMarker) {
  return Tempo_init_$Init$(seen0, tickPosition, bpm, serializationConstructorMarker, objectCreate(protoOf(Tempo)));
}
function Tempo(tickPosition, bpm) {
  this.n1h_1 = tickPosition;
  this.o1h_1 = bpm;
}
protoOf(Tempo).toString = function () {
  return 'Tempo(tickPosition=' + this.n1h_1.toString() + ', bpm=' + this.o1h_1 + ')';
};
protoOf(Tempo).hashCode = function () {
  var result = this.n1h_1.hashCode();
  result = imul(result, 31) + getNumberHashCode(this.o1h_1) | 0;
  return result;
};
protoOf(Tempo).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof Tempo))
    return false;
  var tmp0_other_with_cast = other instanceof Tempo ? other : THROW_CCE();
  if (!this.n1h_1.equals(tmp0_other_with_cast.n1h_1))
    return false;
  if (!equals(this.o1h_1, tmp0_other_with_cast.o1h_1))
    return false;
  return true;
};
function Companion_4() {
}
var Companion_instance_4;
function Companion_getInstance_4() {
  return Companion_instance_4;
}
function $serializer_4() {
  $serializer_instance_4 = this;
  var tmp0_serialDesc = new PluginGeneratedSerialDescriptor('com.sdercolin.utaformatix.data.TimeSignature', this, 3);
  tmp0_serialDesc.ix('measurePosition', false);
  tmp0_serialDesc.ix('numerator', false);
  tmp0_serialDesc.ix('denominator', false);
  this.p1h_1 = tmp0_serialDesc;
}
protoOf($serializer_4).q1h = function (encoder, value) {
  var tmp0_desc = this.p1h_1;
  var tmp1_output = encoder.dq(tmp0_desc);
  tmp1_output.mr(tmp0_desc, 0, value.r1h_1);
  tmp1_output.mr(tmp0_desc, 1, value.s1h_1);
  tmp1_output.mr(tmp0_desc, 2, value.t1h_1);
  tmp1_output.eq(tmp0_desc);
};
protoOf($serializer_4).hn = function (encoder, value) {
  return this.q1h(encoder, value instanceof TimeSignature ? value : THROW_CCE());
};
protoOf($serializer_4).in = function (decoder) {
  var tmp0_desc = this.p1h_1;
  var tmp1_flag = true;
  var tmp2_index = 0;
  var tmp3_bitMask0 = 0;
  var tmp4_local0 = 0;
  var tmp5_local1 = 0;
  var tmp6_local2 = 0;
  var tmp7_input = decoder.dq(tmp0_desc);
  if (tmp7_input.tq()) {
    tmp4_local0 = tmp7_input.iq(tmp0_desc, 0);
    tmp3_bitMask0 = tmp3_bitMask0 | 1;
    tmp5_local1 = tmp7_input.iq(tmp0_desc, 1);
    tmp3_bitMask0 = tmp3_bitMask0 | 2;
    tmp6_local2 = tmp7_input.iq(tmp0_desc, 2);
    tmp3_bitMask0 = tmp3_bitMask0 | 4;
  } else
    while (tmp1_flag) {
      tmp2_index = tmp7_input.uq(tmp0_desc);
      switch (tmp2_index) {
        case -1:
          tmp1_flag = false;
          break;
        case 0:
          tmp4_local0 = tmp7_input.iq(tmp0_desc, 0);
          tmp3_bitMask0 = tmp3_bitMask0 | 1;
          break;
        case 1:
          tmp5_local1 = tmp7_input.iq(tmp0_desc, 1);
          tmp3_bitMask0 = tmp3_bitMask0 | 2;
          break;
        case 2:
          tmp6_local2 = tmp7_input.iq(tmp0_desc, 2);
          tmp3_bitMask0 = tmp3_bitMask0 | 4;
          break;
        default:
          throw UnknownFieldException_init_$Create$(tmp2_index);
      }
    }
  tmp7_input.eq(tmp0_desc);
  return TimeSignature_init_$Create$(tmp3_bitMask0, tmp4_local0, tmp5_local1, tmp6_local2, null);
};
protoOf($serializer_4).gn = function () {
  return this.p1h_1;
};
protoOf($serializer_4).kx = function () {
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  return [IntSerializer_getInstance(), IntSerializer_getInstance(), IntSerializer_getInstance()];
};
var $serializer_instance_4;
function $serializer_getInstance_4() {
  if ($serializer_instance_4 == null)
    new $serializer_4();
  return $serializer_instance_4;
}
function TimeSignature_init_$Init$(seen0, measurePosition, numerator, denominator, serializationConstructorMarker, $this) {
  if (!(7 === (7 & seen0))) {
    throwMissingFieldException(seen0, 7, $serializer_getInstance_4().p1h_1);
  }
  $this.r1h_1 = measurePosition;
  $this.s1h_1 = numerator;
  $this.t1h_1 = denominator;
  return $this;
}
function TimeSignature_init_$Create$(seen0, measurePosition, numerator, denominator, serializationConstructorMarker) {
  return TimeSignature_init_$Init$(seen0, measurePosition, numerator, denominator, serializationConstructorMarker, objectCreate(protoOf(TimeSignature)));
}
function TimeSignature(measurePosition, numerator, denominator) {
  this.r1h_1 = measurePosition;
  this.s1h_1 = numerator;
  this.t1h_1 = denominator;
}
protoOf(TimeSignature).toString = function () {
  return 'TimeSignature(measurePosition=' + this.r1h_1 + ', numerator=' + this.s1h_1 + ', denominator=' + this.t1h_1 + ')';
};
protoOf(TimeSignature).hashCode = function () {
  var result = this.r1h_1;
  result = imul(result, 31) + this.s1h_1 | 0;
  result = imul(result, 31) + this.t1h_1 | 0;
  return result;
};
protoOf(TimeSignature).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof TimeSignature))
    return false;
  var tmp0_other_with_cast = other instanceof TimeSignature ? other : THROW_CCE();
  if (!(this.r1h_1 === tmp0_other_with_cast.r1h_1))
    return false;
  if (!(this.s1h_1 === tmp0_other_with_cast.s1h_1))
    return false;
  if (!(this.t1h_1 === tmp0_other_with_cast.t1h_1))
    return false;
  return true;
};
function Track$Companion$$childSerializers$_anonymous__l58ppb() {
  return new ArrayListSerializer($serializer_getInstance_0());
}
function Companion_5() {
  Companion_instance_5 = this;
  var tmp = this;
  var tmp_0 = LazyThreadSafetyMode_PUBLICATION_getInstance();
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  tmp.u1h_1 = [null, lazy(tmp_0, Track$Companion$$childSerializers$_anonymous__l58ppb), null];
}
var Companion_instance_5;
function Companion_getInstance_5() {
  if (Companion_instance_5 == null)
    new Companion_5();
  return Companion_instance_5;
}
function $serializer_5() {
  $serializer_instance_5 = this;
  var tmp0_serialDesc = new PluginGeneratedSerialDescriptor('com.sdercolin.utaformatix.data.Track', this, 3);
  tmp0_serialDesc.ix('name', false);
  tmp0_serialDesc.ix('notes', true);
  tmp0_serialDesc.ix('pitch', true);
  this.v1h_1 = tmp0_serialDesc;
}
protoOf($serializer_5).w1h = function (encoder, value) {
  var tmp0_desc = this.v1h_1;
  var tmp1_output = encoder.dq(tmp0_desc);
  var tmp2_cached = Companion_getInstance_5().u1h_1;
  tmp1_output.rr(tmp0_desc, 0, value.x1h_1);
  if (tmp1_output.zr(tmp0_desc, 1) ? true : !equals(value.y1h_1, emptyList())) {
    tmp1_output.tr(tmp0_desc, 1, tmp2_cached[1].w(), value.y1h_1);
  }
  if (tmp1_output.zr(tmp0_desc, 2) ? true : !value.z1h_1.equals(new Pitch())) {
    tmp1_output.tr(tmp0_desc, 2, $serializer_getInstance_1(), value.z1h_1);
  }
  tmp1_output.eq(tmp0_desc);
};
protoOf($serializer_5).hn = function (encoder, value) {
  return this.w1h(encoder, value instanceof Track ? value : THROW_CCE());
};
protoOf($serializer_5).in = function (decoder) {
  var tmp0_desc = this.v1h_1;
  var tmp1_flag = true;
  var tmp2_index = 0;
  var tmp3_bitMask0 = 0;
  var tmp4_local0 = null;
  var tmp5_local1 = null;
  var tmp6_local2 = null;
  var tmp7_input = decoder.dq(tmp0_desc);
  var tmp8_cached = Companion_getInstance_5().u1h_1;
  if (tmp7_input.tq()) {
    tmp4_local0 = tmp7_input.nq(tmp0_desc, 0);
    tmp3_bitMask0 = tmp3_bitMask0 | 1;
    tmp5_local1 = tmp7_input.pq(tmp0_desc, 1, tmp8_cached[1].w(), tmp5_local1);
    tmp3_bitMask0 = tmp3_bitMask0 | 2;
    tmp6_local2 = tmp7_input.pq(tmp0_desc, 2, $serializer_getInstance_1(), tmp6_local2);
    tmp3_bitMask0 = tmp3_bitMask0 | 4;
  } else
    while (tmp1_flag) {
      tmp2_index = tmp7_input.uq(tmp0_desc);
      switch (tmp2_index) {
        case -1:
          tmp1_flag = false;
          break;
        case 0:
          tmp4_local0 = tmp7_input.nq(tmp0_desc, 0);
          tmp3_bitMask0 = tmp3_bitMask0 | 1;
          break;
        case 1:
          tmp5_local1 = tmp7_input.pq(tmp0_desc, 1, tmp8_cached[1].w(), tmp5_local1);
          tmp3_bitMask0 = tmp3_bitMask0 | 2;
          break;
        case 2:
          tmp6_local2 = tmp7_input.pq(tmp0_desc, 2, $serializer_getInstance_1(), tmp6_local2);
          tmp3_bitMask0 = tmp3_bitMask0 | 4;
          break;
        default:
          throw UnknownFieldException_init_$Create$(tmp2_index);
      }
    }
  tmp7_input.eq(tmp0_desc);
  return Track_init_$Create$(tmp3_bitMask0, tmp4_local0, tmp5_local1, tmp6_local2, null);
};
protoOf($serializer_5).gn = function () {
  return this.v1h_1;
};
protoOf($serializer_5).kx = function () {
  var tmp0_cached = Companion_getInstance_5().u1h_1;
  // Inline function 'kotlin.arrayOf' call
  // Inline function 'kotlin.js.unsafeCast' call
  // Inline function 'kotlin.js.asDynamic' call
  return [StringSerializer_getInstance(), tmp0_cached[1].w(), $serializer_getInstance_1()];
};
var $serializer_instance_5;
function $serializer_getInstance_5() {
  if ($serializer_instance_5 == null)
    new $serializer_5();
  return $serializer_instance_5;
}
function Track_init_$Init$(seen0, name, notes, pitch, serializationConstructorMarker, $this) {
  if (!(1 === (1 & seen0))) {
    throwMissingFieldException(seen0, 1, $serializer_getInstance_5().v1h_1);
  }
  $this.x1h_1 = name;
  if (0 === (seen0 & 2))
    $this.y1h_1 = emptyList();
  else
    $this.y1h_1 = notes;
  if (0 === (seen0 & 4))
    $this.z1h_1 = new Pitch();
  else
    $this.z1h_1 = pitch;
  return $this;
}
function Track_init_$Create$(seen0, name, notes, pitch, serializationConstructorMarker) {
  return Track_init_$Init$(seen0, name, notes, pitch, serializationConstructorMarker, objectCreate(protoOf(Track)));
}
function Track(name, notes, pitch) {
  Companion_getInstance_5();
  notes = notes === VOID ? emptyList() : notes;
  pitch = pitch === VOID ? new Pitch() : pitch;
  this.x1h_1 = name;
  this.y1h_1 = notes;
  this.z1h_1 = pitch;
}
protoOf(Track).toString = function () {
  return 'Track(name=' + this.x1h_1 + ', notes=' + toString(this.y1h_1) + ', pitch=' + this.z1h_1.toString() + ')';
};
protoOf(Track).hashCode = function () {
  var result = getStringHashCode(this.x1h_1);
  result = imul(result, 31) + hashCode(this.y1h_1) | 0;
  result = imul(result, 31) + this.z1h_1.hashCode() | 0;
  return result;
};
protoOf(Track).equals = function (other) {
  if (this === other)
    return true;
  if (!(other instanceof Track))
    return false;
  var tmp0_other_with_cast = other instanceof Track ? other : THROW_CCE();
  if (!(this.x1h_1 === tmp0_other_with_cast.x1h_1))
    return false;
  if (!equals(this.y1h_1, tmp0_other_with_cast.y1h_1))
    return false;
  if (!this.z1h_1.equals(tmp0_other_with_cast.z1h_1))
    return false;
  return true;
};
//region block: post-declaration
protoOf($serializer).lx = typeParametersSerializers;
protoOf($serializer_0).lx = typeParametersSerializers;
protoOf($serializer_1).lx = typeParametersSerializers;
protoOf($serializer_2).lx = typeParametersSerializers;
protoOf($serializer_3).lx = typeParametersSerializers;
protoOf($serializer_4).lx = typeParametersSerializers;
protoOf($serializer_5).lx = typeParametersSerializers;
//endregion
//region block: init
Companion_instance = new Companion();
Companion_instance_0 = new Companion_0();
Companion_instance_3 = new Companion_3();
Companion_instance_4 = new Companion_4();
//endregion
//region block: exports
export {
  Document as Document2aswlqr73k5nf,
  Note as Note11inrxwizlv1j,
  Pitch as Pitch2dw1wooygrcgt,
  Project as Project25ti7cizgydza,
  Tempo as Tempoofwv4qaqmn6v,
  TimeSignature as TimeSignature2j5utkjmz6oix,
  Track as Trackd3dq40vox3oi,
  Companion_instance as Companion_instance20j12av8bt1rg,
};
//endregion

//# sourceMappingURL=utaformatix-data.mjs.map
