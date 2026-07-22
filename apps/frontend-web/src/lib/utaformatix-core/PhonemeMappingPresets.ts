export interface PhonemeMappingPreset {
    name: string;
    filename: string;
}

export const PhonemeMappingPresets: PhonemeMappingPreset[] = [
    { name: "Japanese (SynthV to VOCALOID)", filename: "SynthV JA to Vocaloid JA.txt" },
    { name: "Japanese (VOCALOID to SynthV)", filename: "Vocaloid JA to SynthV JA.txt" },
    { name: "English (SynthV to VOCALOID)", filename: "SynthV EN to Vocaloid EN.txt" },
    { name: "English: ARPAsing (SynthV to OpenUtau)", filename: "SynthV EN to OpenUtau ARPAsing.txt" },
    { name: "English: X-SAMPA (SynthV to OpenUtau)", filename: "SynthV EN to OpenUtau X-SAMPA EN.txt" },
    { name: "English: VCCV (SynthV to OpenUtau)", filename: "SynthV EN to OpenUtau VCCV.txt" },
    { name: "English (VOCALOID to SynthV)", filename: "Vocaloid EN to SynthV EN.txt" },
    { name: "English: ARPAsing (VOCALOID to OpenUtau)", filename: "Vocaloid EN to OpenUtau ARPAsing.txt" },
    { name: "English: X-SAMPA (VOCALOID to OpenUtau)", filename: "Vocaloid EN to OpenUtau X-SAMPA EN.txt" },
    { name: "English: VCCV (VOCALOID to OpenUtau)", filename: "Vocaloid EN to OpenUtau VCCV.txt" },
    { name: "English: ARPAsing (OpenUtau to SynthV)", filename: "OpenUtau ARPAsing to SynthV EN.txt" },
    { name: "English: ARPAsing (OpenUtau to VOCALOID)", filename: "OpenUtau ARPAsing to Vocaloid EN.txt" },
    { name: "English: ARPAsing to X-SAMPA (OpenUtau to OpenUtau)", filename: "OpenUtau ARPAsing to OpenUtau X-SAMPA EN.txt" },
    { name: "English: ARPAsing to VCCV (OpenUtau to OpenUtau)", filename: "OpenUtau ARPAsing to OpenUtau VCCV.txt" },
    { name: "English: X-SAMPA (OpenUtau to SynthV)", filename: "OpenUtau X-SAMPA EN to SynthV EN.txt" },
    { name: "English: X-SAMPA (OpenUtau to VOCALOID)", filename: "OpenUtau X-SAMPA EN to Vocaloid EN.txt" },
    { name: "English: X-SAMPA to ARPAsing (OpenUtau to OpenUtau)", filename: "OpenUtau X-SAMPA EN to OpenUtau ARPAsing.txt" },
    { name: "English: X-SAMPA to VCCV (OpenUtau to OpenUtau)", filename: "OpenUtau X-SAMPA EN to OpenUtau VCCV.txt" },
    { name: "English: VCCV (OpenUtau to SynthV)", filename: "OpenUtau VCCV to SynthV EN.txt" },
    { name: "English: VCCV (OpenUtau to VOCALOID)", filename: "OpenUtau VCCV to Vocaloid EN.txt" },
    { name: "English: VCCV to ARPAsing (OpenUtau to OpenUtau)", filename: "OpenUtau VCCV to OpenUtau ARPAsing.txt" },
    { name: "English: VCCV to X-SAMPA (OpenUtau to OpenUtau)", filename: "OpenUtau VCCV to OpenUtau X-SAMPA EN.txt" },
];
