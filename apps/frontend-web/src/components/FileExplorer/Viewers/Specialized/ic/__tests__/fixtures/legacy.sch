EESchema Schematic File Version 4
LIBS:legacy-cache
EELAYER 30 0
EELAYER END
$Descr A4 11693 8268
encoding utf-8
Sheet 1 1
Title "Legacy Demo"
Date "2026-09-10"
Rev "B"
Comp "RAG"
Comment1 "legacy smoke test"
Comment2 ""
Comment3 ""
Comment4 ""
$EndDescr
$Comp
L Device:R R1
U 1 1 5EEE0001
P 4000 3000
F 0 "R1" V 3900 3000 50  0000 C CNN
F 1 "4k7" V 4100 3000 50  0000 C CNN
F 2 "" H 4000 3000 50  0001 C CNN
F 3 "~" H 4000 3000 50  0001 C CNN
	1    4000 3000
	1    0    0    -1  
$EndComp
$Comp
L Device:C C1
U 1 1 5EEE0002
P 5000 3200
F 0 "C1" H 5100 3300 50  0000 L CNN
F 1 "22u" H 5100 3100 50  0000 L CNN
	1    5000 3200
	1    0    0    -1  
$EndComp
Wire Wire Line
	4000 2700 4000 2850
Wire Wire Line
	4000 3150 4000 3600
Wire Wire Line
	4000 3600 5000 3600
Wire Wire Line
	5000 3600 5000 3350
Connection ~ 4000 3600
Text Label 4050 2700 0    50   ~ 0
VIN
Text GLabel 3600 3600 0    50   Input ~ 0
GNDNET
Text Notes 3400 2400 0    60   ~ 0
Legacy EESchema smoke test
NoConn ~ 5400 2700
$Sheet
S 6000 2700 1200 800 
U 5EEE0003
F0 "power" 50
F1 "power.sch" 50
F2 "VBUS" I L 6000 2900 50 
$EndSheet
$EndSCHEMATC
