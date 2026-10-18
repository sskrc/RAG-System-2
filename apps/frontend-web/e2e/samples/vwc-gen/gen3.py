# Text-ish samples for TextEditor-hosted views + small binaries (onnx, swf, sb3, pmx, disk images).
import struct, os, sys, json, zipfile, io, gzip
D = sys.argv[1]
def w(name, data):
    with open(os.path.join(D, name), 'wb' if isinstance(data, bytes) else 'w', **({} if isinstance(data, bytes) else {'newline': ''})) as f: f.write(data)

# ---- Vensim .mdl: population model with a stock, flow, aux, comment and a graph
mdl = r'''{UTF-8}
Population= INTEG (births-deaths, 100)
	~	people
	~	The number of people.
	|
births= Population*birth rate
	~	people/Year
	~		|
deaths= Population/life expectancy
	~	people/Year
	~		|
birth rate= 0.03
	~	1/Year [0,0.1,0.001]
	~		|
life expectancy= 60
	~	Year [20,100,1]
	~		|
********************************************************
	.Control
********************************************************~
		Simulation Control Parameters
	|
FINAL TIME = 100
	~	Year
	~	The final time for the simulation.
	|
INITIAL TIME = 0
	~	Year
	~	The initial time for the simulation.
	|
SAVEPER = TIME STEP
	~	Year [0,?]
	~	The frequency with which output is stored.
	|
TIME STEP = 1
	~	Year [0,?]
	~	The time step for the simulation.
	|
\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*View 1
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,Population,400,200,40,20,3,3,0,0,0,0,0,0
12,2,48,180,200,10,8,0,3,0,0,-1,0,0,0
1,3,5,1,4,0,0,22,0,0,0,-1--1--1,,1|(337,200)|
1,4,5,2,100,0,0,22,0,0,0,-1--1--1,,1|(216,200)|
11,5,48,276,200,6,8,34,3,0,0,1,0,0,0
10,6,births,276,227,24,11,40,3,0,0,-1,0,0,0
12,7,48,620,200,10,8,0,3,0,0,-1,0,0,0
1,8,10,7,4,0,0,22,0,0,0,-1--1--1,,1|(583,200)|
1,9,10,1,100,0,0,22,0,0,0,-1--1--1,,1|(463,200)|
11,10,48,523,200,6,8,34,3,0,0,1,0,0,0
10,11,deaths,523,227,25,11,40,3,0,0,-1,0,0,0
10,12,birth rate,276,320,36,11,8,3,0,0,0,0,0,0
10,13,life expectancy,523,320,50,11,8,3,0,0,0,0,0,0
1,14,12,6,0,0,0,0,0,64,0,-1--1--1,,1|(0,0)|
1,15,1,6,1,0,0,0,0,64,0,-1--1--1,,1|(0,0)|
1,16,1,11,1,0,0,0,0,64,0,-1--1--1,,1|(0,0)|
1,17,13,11,1,0,0,0,0,64,0,-1--1--1,,1|(0,0)|
12,18,0,400,90,120,20,8,7,0,0,-1,0,0,0
Simple population model
///---\\\
:GRAPH Population_graph
:TITLE Population over time
:SCALE
:VAR Population
:VAR births
:L<%^E!@
1:Current.vdfx
9:Current
22:Year,Years
15:0,0,0,0,0,0
19:100,0
5:Population
'''
w('population.mdl', mdl.replace('\n', '\r\n'))

# ---- osu! beatmap
osu = '''osu file format v14

[General]
AudioFilename: audio.mp3
Mode: 0

[Metadata]
Title:Test Song
TitleUnicode:テストソング
Artist:Test Artist
Creator:tester
Version:Normal

[Difficulty]
HPDrainRate:5
CircleSize:4
OverallDifficulty:6
ApproachRate:7
SliderMultiplier:1.4
SliderTickRate:1

[TimingPoints]
0,500,4,2,0,60,1,0

[HitObjects]
256,192,1000,1,0,0:0:0:0:
100,100,1500,1,0,0:0:0:0:
400,300,2000,2,0,B|450:250|500:300,1,140
256,192,3000,12,0,4000,0:0:0:0:
50,350,4500,5,2,0:0:0:0:
'''
w('song.osu', osu)

# ---- Chrome trace events
ev = [{"name": "main", "ph": "X", "ts": 0, "dur": 900, "pid": 1, "tid": 1, "args": {"frame": 1}},
      {"name": "parseHTML", "ph": "X", "ts": 20, "dur": 180, "pid": 1, "tid": 1, "args": {"url": "/index.html"}},
      {"name": "layout", "ph": "X", "ts": 250, "dur": 120, "pid": 1, "tid": 1, "args": {}},
      {"name": "paint", "ph": "X", "ts": 400, "dur": 60, "pid": 1, "tid": 2, "args": {"layers": 3}},
      {"name": "gc", "ph": "i", "ts": 470, "pid": 1, "tid": 1, "s": "t"},
      {"name": "fetch", "ph": "B", "ts": 500, "pid": 1, "tid": 3},
      {"name": "fetch", "ph": "E", "ts": 780, "pid": 1, "tid": 3}]
w('page.traceevents', json.dumps({"traceEvents": ev, "displayTimeUnit": "ms"}, indent=1))

# ---- FSL bvec (3 rows) + bval
import math
dirs = [(0, 0, 0)] + [(math.cos(2 * math.pi * k / 12) * math.sin(math.acos(1 - 2 * (k + .5) / 12)), math.sin(2 * math.pi * k / 12) * math.sin(math.acos(1 - 2 * (k + .5) / 12)), 1 - 2 * (k + .5) / 12) for k in range(12)]
w('dwi.bvec', '\n'.join(' '.join(f'{d[i]:.6f}' for d in dirs) for i in range(3)) + '\n')

# ---- StepMania .dwi
w('dance.dwi', '#TITLE:Test Dance;\n#ARTIST:Tester;\n#BPM:140.000;\n#GAP:120;\n#SINGLE:BASIC:3:24680000<46>0000(2468)8282;\n#SINGLE:ANOTHER:6:2468<28>46A0B02468<48>2468;\n#DOUBLE:BASIC:4:24680000:86420000;\n')

# ---- Unity scene + ShaderLab + Qt .ui
unity = '''%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!29 &1
OcclusionCullingSettings:
  m_ObjectHideFlags: 0
  serializedVersion: 2
--- !u!1 &100
GameObject:
  m_ObjectHideFlags: 0
  serializedVersion: 6
  m_Component:
  - component: {fileID: 400}
  - component: {fileID: 2300}
  m_Layer: 0
  m_Name: Player
  m_TagString: Player
  m_IsActive: 1
--- !u!4 &400
Transform:
  m_ObjectHideFlags: 0
  m_GameObject: {fileID: 100}
  m_LocalRotation: {x: 0, y: 0, z: 0, w: 1}
  m_LocalPosition: {x: 0, y: 1, z: -2}
  m_LocalScale: {x: 1, y: 1, z: 1}
  m_Children:
  - {fileID: 401}
  m_Father: {fileID: 0}
--- !u!23 &2300
MeshRenderer:
  m_ObjectHideFlags: 0
  m_GameObject: {fileID: 100}
  m_Enabled: 1
  m_CastShadows: 1
--- !u!1 &101
GameObject:
  m_ObjectHideFlags: 0
  m_Component:
  - component: {fileID: 401}
  m_Layer: 0
  m_Name: Camera
  m_IsActive: 1
--- !u!4 &401
Transform:
  m_ObjectHideFlags: 0
  m_GameObject: {fileID: 101}
  m_LocalPosition: {x: 0, y: 2, z: -5}
  m_Children: []
  m_Father: {fileID: 400}
--- !u!1 &102
GameObject:
  m_ObjectHideFlags: 0
  m_Component:
  - component: {fileID: 402}
  m_Layer: 0
  m_Name: Directional Light
  m_IsActive: 1
--- !u!4 &402
Transform:
  m_ObjectHideFlags: 0
  m_GameObject: {fileID: 102}
  m_LocalPosition: {x: 0, y: 3, z: 0}
  m_Children: []
  m_Father: {fileID: 0}
'''
w('level.unity', unity)
shader = '''Shader "Custom/Toon"
{
    Properties
    {
        _MainTex ("Texture", 2D) = "white" {}
        _Color ("Tint", Color) = (1,1,1,1)
        _Steps ("Steps", Range(1, 8)) = 3
    }
    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" }
        LOD 200
        Pass
        {
            Name "FORWARD"
            Tags { "LightMode"="ForwardBase" }
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "UnityCG.cginc"
            sampler2D _MainTex; float4 _Color; float _Steps;
            struct v2f { float4 pos : SV_POSITION; float2 uv : TEXCOORD0; };
            v2f vert (appdata_base v) { v2f o; o.pos = UnityObjectToClipPos(v.vertex); o.uv = v.texcoord; return o; }
            fixed4 frag (v2f i) : SV_Target { return tex2D(_MainTex, i.uv) * _Color; }
            ENDCG
        }
        Pass
        {
            Name "SHADOWCASTER"
            Tags { "LightMode"="ShadowCaster" }
        }
    }
    FallBack "Diffuse"
}
'''
w('toon.shader', shader)
ui = '''<?xml version="1.0" encoding="UTF-8"?>
<ui version="4.0">
 <class>LoginDialog</class>
 <widget class="QDialog" name="LoginDialog">
  <property name="windowTitle"><string>Login</string></property>
  <layout class="QVBoxLayout" name="verticalLayout">
   <item>
    <widget class="QLabel" name="label"><property name="text"><string>User name</string></property></widget>
   </item>
   <item>
    <widget class="QLineEdit" name="userEdit"/>
   </item>
   <item>
    <layout class="QHBoxLayout" name="buttons">
     <item><widget class="QPushButton" name="okButton"><property name="text"><string>OK</string></property></widget></item>
     <item><widget class="QPushButton" name="cancelButton"><property name="text"><string>Cancel</string></property></widget></item>
    </layout>
   </item>
  </layout>
 </widget>
</ui>
'''
w('login.ui', ui)

# ---- STEP: cube fixture from occt-import-js test files (copied by the shell), gzipped copy for the CadPreview route
step = open(os.path.join(D, 'cube.stp'), 'rb').read()
w('part.step.gz', gzip.compress(step, mtime=0))

# ---- ONNX (Identity x -> y, opset 13)
w('identity.onnx', bytes.fromhex('08073A1F0A100A0178120179220849646' + '56E74697479120167' + '5A030A0178' + '62030A0179' + '4202100D'))

# ---- SWF (FWS v10, 550x400, red bg, ShowFrame, End)
w('movie.swf', bytes.fromhex('4657530A1E00000078000005F00000FA0000018010043020FF0000400000000'.replace(' ', '') if False else '46 57 53 0A 1E 00 00 00 78 00 05 5F 00 00 0F A0 00 00 18 01 00 43 02 FF 00 00 40 00 00 00'.replace(' ', '')))

# ---- Scratch .sb3 (stage only, one svg backdrop)
svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360"><rect width="480" height="360" fill="#9cf"/></svg>'
import hashlib
md5 = hashlib.md5(svg).hexdigest()
proj = {"targets": [{"isStage": True, "name": "Stage", "variables": {}, "lists": {}, "broadcasts": {}, "blocks": {}, "comments": {}, "currentCostume": 0,
         "costumes": [{"name": "backdrop1", "dataFormat": "svg", "assetId": md5, "md5ext": md5 + ".svg", "rotationCenterX": 240, "rotationCenterY": 180}],
         "sounds": [], "volume": 100, "layerOrder": 0, "tempo": 60, "videoTransparency": 50, "videoState": "on", "textToSpeechLanguage": None}],
        "monitors": [], "extensions": [], "meta": {"semver": "3.0.0", "vm": "0.2.0", "agent": "gen3"}}
bio = io.BytesIO()
with zipfile.ZipFile(bio, 'w', zipfile.ZIP_DEFLATED) as z:
    for n, b in (('project.json', json.dumps(proj).encode()), (md5 + '.svg', svg)):
        z.writestr(zipfile.ZipInfo(n, date_time=(2026, 10, 1, 0, 0, 0)), b)
w('game.sb3', bio.getvalue())

# ---- draw.io
w('flow.drawio', '<mxfile><diagram id="d" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Start" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>\n')

# ---- tiny PMX (one triangle)
f = lambda *v: struct.pack('<%df' % len(v), *v); tb = struct.pack('<I', 0); I = lambda *v: struct.pack('<%dI' % len(v), *v)
b = b'PMX ' + f(2.0) + bytes([8, 0, 0, 1, 1, 1, 1, 1, 1]) + tb * 4 + I(3)
for x, y in ((-5, 5), (5, 5), (0, 15)): b += f(x, y, 0, 0, 0, -1, 0, 0) + bytes([0, 0]) + f(1)
b += I(3) + bytes([0, 1, 2]) + I(0)
b += I(1) + tb + tb + f(1, .5, .5, 1) + f(0, 0, 0) + f(5) + f(.5, .5, .5) + bytes([1]) + f(0, 0, 0, 1) + f(1) + bytes([255, 255, 0, 1, 0]) + tb + I(3)
b += I(1) + tb + tb + f(0, 0, 0) + bytes([255]) + I(0) + struct.pack('<H', 0) + f(0, 0, 0)
b += I(0, 0, 0, 0)
w('tri.pmx', b)

# ---- disk images: raw (MBR-ish) and qcow2 header
raw = bytearray(64 * 1024); raw[510:512] = b'\x55\xaa'; raw[0:3] = b'\xeb\x3c\x90'; raw[3:11] = b'MSDOS5.0'
w('disk.img', bytes(raw))
q = bytearray(512); q[0:4] = b'QFI\xfb'; q[4:8] = struct.pack('>I', 3); q[24:32] = struct.pack('>Q', 64 * 1024 * 1024)
w('vm.qcow2', bytes(q))
