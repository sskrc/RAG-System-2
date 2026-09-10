<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE eagle SYSTEM "eagle.dtd">
<eagle version="9.6.2">
<drawing>
<settings>
<setting alwaysvectorfont="no"/>
</settings>
<grid distance="0.1" unitdist="inch" unit="inch" style="lines" multiple="1" display="no"/>
<layers>
<layer number="91" name="Nets" color="2" fill="1" visible="yes" active="yes"/>
<layer number="92" name="Busses" color="1" fill="1" visible="yes" active="yes"/>
<layer number="93" name="Pins" color="2" fill="1" visible="no" active="yes"/>
<layer number="94" name="Symbols" color="4" fill="1" visible="yes" active="yes"/>
<layer number="95" name="Names" color="7" fill="1" visible="yes" active="yes"/>
<layer number="96" name="Values" color="7" fill="1" visible="yes" active="yes"/>
<layer number="97" name="Info" color="7" fill="1" visible="yes" active="yes"/>
</layers>
<schematic xreflabel="%F%N/%S.%C%R" xrefpart="/%S.%C%R">
<libraries>
<library name="demo">
<packages>
<package name="R0805">
<wire x1="-1.6" y1="0.9" x2="1.6" y2="0.9" width="0.127" layer="21"/>
<wire x1="-1.6" y1="-0.9" x2="1.6" y2="-0.9" width="0.127" layer="21"/>
<smd name="1" x="-0.9375" y="0" dx="1.025" dy="1.4" layer="1" roundness="20"/>
<smd name="2" x="0.9375" y="0" dx="1.025" dy="1.4" layer="1" roundness="20"/>
<text x="-1.6" y="1.2" size="0.8" layer="25">&gt;NAME</text>
<text x="-1.6" y="-2" size="0.8" layer="27">&gt;VALUE</text>
</package>
<package name="C-DISC">
<circle x="0" y="0" radius="2.5" width="0.15" layer="21"/>
<pad name="1" x="-2.5" y="0" drill="0.8" diameter="1.6" shape="round"/>
<pad name="2" x="2.5" y="0" drill="0.8" diameter="1.6" shape="square"/>
<text x="-2.5" y="3" size="0.8" layer="25">&gt;NAME</text>
</package>
<package name="DIP8">
<wire x1="-5.08" y1="3.81" x2="5.08" y2="3.81" width="0.2" layer="21"/>
<wire x1="5.08" y1="3.81" x2="5.08" y2="-3.81" width="0.2" layer="21"/>
<wire x1="5.08" y1="-3.81" x2="-5.08" y2="-3.81" width="0.2" layer="21"/>
<wire x1="-5.08" y1="-3.81" x2="-5.08" y2="3.81" width="0.2" layer="21"/>
<pad name="1" x="-3.81" y="-3.81" drill="0.8" shape="square"/>
<pad name="2" x="-1.27" y="-3.81" drill="0.8"/>
<pad name="3" x="1.27" y="-3.81" drill="0.8"/>
<pad name="4" x="3.81" y="-3.81" drill="0.8"/>
<pad name="5" x="3.81" y="3.81" drill="0.8"/>
<pad name="6" x="1.27" y="3.81" drill="0.8"/>
<pad name="7" x="-1.27" y="3.81" drill="0.8"/>
<pad name="8" x="-3.81" y="3.81" drill="0.8"/>
<hole x="0" y="0" drill="1.2"/>
<text x="-5.08" y="4.2" size="1" layer="25">&gt;NAME</text>
</package>
</packages>
<symbols>
<symbol name="R">
<rectangle x1="-2.54" y1="-0.889" x2="2.54" y2="0.889" layer="94"/>
<pin name="1" x="-5.08" y="0" visible="off" length="short" direction="pas"/>
<pin name="2" x="5.08" y="0" visible="off" length="short" direction="pas" rot="R180"/>
<text x="-3.81" y="1.4" size="1.778" layer="95">&gt;NAME</text>
<text x="-3.81" y="-3.0" size="1.778" layer="96">&gt;VALUE</text>
</symbol>
<symbol name="C">
<wire x1="-2.54" y1="0.635" x2="2.54" y2="0.635" width="0.508" layer="94"/>
<wire x1="-2.54" y1="-0.635" x2="2.54" y2="-0.635" width="0.508" layer="94"/>
<pin name="1" x="0" y="2.54" visible="off" length="short" direction="pas" rot="R270"/>
<pin name="2" x="0" y="-2.54" visible="off" length="short" direction="pas" rot="R90"/>
<text x="1.524" y="0.635" size="1.778" layer="95">&gt;NAME</text>
<text x="1.524" y="-2.54" size="1.778" layer="96">&gt;VALUE</text>
</symbol>
<symbol name="OPAMP">
<wire x1="-5.08" y1="5.08" x2="5.08" y2="0" width="0.254" layer="94"/>
<wire x1="5.08" y1="0" x2="-5.08" y2="-5.08" width="0.254" layer="94"/>
<wire x1="-5.08" y1="-5.08" x2="-5.08" y2="5.08" width="0.254" layer="94"/>
<circle x="6.35" y="0" radius="0.5" width="0.254" layer="94"/>
<pin name="IN+" x="-7.62" y="2.54" length="short" direction="in"/>
<pin name="IN-" x="-7.62" y="-2.54" length="short" direction="in" function="dot"/>
<pin name="OUT" x="10.16" y="0" length="short" direction="out" rot="R180"/>
<text x="-5.08" y="6" size="1.778" layer="95">&gt;NAME</text>
</symbol>
<symbol name="GND">
<wire x1="-1.905" y1="0" x2="1.905" y2="0" width="0.254" layer="94"/>
<wire x1="-1.27" y1="-0.635" x2="1.27" y2="-0.635" width="0.254" layer="94"/>
<pin name="GND" x="0" y="2.54" visible="off" length="short" direction="sup" rot="R270"/>
<text x="-2.54" y="-2.54" size="1.778" layer="96">&gt;VALUE</text>
</symbol>
</symbols>
<devicesets>
<deviceset name="R" prefix="R" uservalue="yes">
<gates><gate name="G$1" symbol="R" x="0" y="0"/></gates>
<devices>
<device name="0805" package="R0805">
<connects><connect gate="G$1" pin="1" pad="1"/><connect gate="G$1" pin="2" pad="2"/></connects>
</device>
</devices>
</deviceset>
<deviceset name="C" prefix="C" uservalue="yes">
<gates><gate name="G$1" symbol="C" x="0" y="0"/></gates>
<devices>
<device name="-DISC" package="C-DISC">
<connects><connect gate="G$1" pin="1" pad="1"/><connect gate="G$1" pin="2" pad="2"/></connects>
</device>
</devices>
</deviceset>
<deviceset name="LM358" prefix="IC">
<gates>
<gate name="A" symbol="OPAMP" x="0" y="0"/>
<gate name="B" symbol="OPAMP" x="0" y="-25.4"/>
</gates>
<devices>
<device name="" package="DIP8">
<connects>
<connect gate="A" pin="IN+" pad="3"/>
<connect gate="A" pin="IN-" pad="2"/>
<connect gate="A" pin="OUT" pad="1"/>
<connect gate="B" pin="IN+" pad="5"/>
<connect gate="B" pin="IN-" pad="6"/>
<connect gate="B" pin="OUT" pad="7"/>
</connects>
</device>
</devices>
</deviceset>
<deviceset name="GND" prefix="SUPPLY">
<gates><gate name="G$1" symbol="GND" x="0" y="0"/></gates>
<devices><device name=""/></devices>
</deviceset>
</devicesets>
</library>
</libraries>
<parts>
<part name="R1" library="demo" deviceset="R" device="0805" value="10k"/>
<part name="C1" library="demo" deviceset="C" device="-DISC" value="100n"/>
<part name="IC1" library="demo" deviceset="LM358" device=""/>
<part name="SUPPLY1" library="demo" deviceset="GND" device="" value="GND"/>
</parts>
<sheets>
<sheet>
<description>Input stage</description>
<plain>
<frame x1="0" y1="0" x2="279.4" y2="215.9" columns="8" rows="5" layer="94"/>
<text x="10.16" y="200.66" size="2.54" layer="97">EAGLE smoke test</text>
</plain>
<instances>
<instance part="R1" gate="G$1" x="66.04" y="147.32"/>
<instance part="C1" gate="G$1" x="88.9" y="139.7" rot="R0"/>
<instance part="IC1" gate="A" x="127" y="147.32"/>
<instance part="SUPPLY1" gate="G$1" x="88.9" y="127" smashed="yes">
<attribute name="VALUE" x="86.36" y="124.46" size="1.778" layer="96"/>
</instance>
</instances>
<busses>
<bus name="DATA[0..3]">
<segment>
<wire x1="20.32" y1="60.96" x2="76.2" y2="60.96" width="0.762" layer="92"/>
<label x="22.86" y="62.23" size="1.778" layer="95"/>
</segment>
</bus>
</busses>
<nets>
<net name="IN" class="0">
<segment>
<wire x1="45.72" y1="147.32" x2="60.96" y2="147.32" width="0.1524" layer="91"/>
<label x="46.99" y="148.59" size="1.778" layer="95"/>
<pinref part="R1" gate="G$1" pin="1"/>
</segment>
</net>
<net name="MID" class="0">
<segment>
<wire x1="71.12" y1="147.32" x2="88.9" y2="147.32" width="0.1524" layer="91"/>
<wire x1="88.9" y1="147.32" x2="119.38" y2="147.32" width="0.1524" layer="91"/>
<wire x1="88.9" y1="147.32" x2="88.9" y2="142.24" width="0.1524" layer="91"/>
<junction x="88.9" y="147.32"/>
<label x="93.98" y="148.59" size="1.778" layer="95"/>
<pinref part="R1" gate="G$1" pin="2"/>
<pinref part="C1" gate="G$1" pin="1"/>
<pinref part="IC1" gate="A" pin="IN+"/>
</segment>
</net>
<net name="GND" class="0">
<segment>
<wire x1="88.9" y1="137.16" x2="88.9" y2="129.54" width="0.1524" layer="91"/>
<pinref part="C1" gate="G$1" pin="2"/>
<pinref part="SUPPLY1" gate="G$1" pin="GND"/>
</segment>
</net>
</nets>
</sheet>
<sheet>
<description>Output stage</description>
<plain/>
<instances>
<instance part="IC1" gate="B" x="127" y="88.9"/>
</instances>
<busses/>
<nets>
<net name="OUT" class="0">
<segment>
<wire x1="137.16" y1="88.9" x2="157.48" y2="88.9" width="0.1524" layer="91"/>
<label x="140" y="90.17" size="1.778" layer="95"/>
<pinref part="IC1" gate="B" pin="OUT"/>
</segment>
</net>
</nets>
</sheet>
</sheets>
</schematic>
</drawing>
</eagle>
