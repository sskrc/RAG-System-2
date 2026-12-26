import { looksLikeGameBoyRom } from './Specialized/sequence/gbSniff';
import { looksLikeEagle, looksLikeEagleBin, looksLikeXschem, sniffKicad } from './Specialized/ic/ecadSniff';
import { looksLikeCevioTalk } from './Audio/voiceProject';
import { looksLikeVensimMdl } from './Specialized/vensim/mdlSniff';
import { sniffGameAudio, sniffImpulse, sniffAnnotation } from './Specialized/audioExtra/sniff';
import { sniffFantasyConsole, sniffGameReport, sniffRetroArchive, sniffSourceAsset } from './Specialized/gameAsset/sniff';
import { looksLikeAbcScore } from './Specialized/abcScore/abcSniff';
import { sniffLego } from './Specialized/lego/sniff';
import { sniffSer } from './Specialized/ser/sniff';
import { sniffBiosignal } from './Specialized/edf/biosignalSniff';
import { looksLikeRetroImage } from './Image/retro/sniff';
import { looksLikeSpssSav } from './Specialized/dataTable/spssCommon';
import { looksLikeBigTrack, looksLikeAlignmentFile } from './Specialized/genomics/sniff';
import { isGramsSpc, isLasWellLog } from './Specialized/signalPlot/sniff';
import { sniffGeoExtra } from './Specialized/geo';
import { sniffOpenSim } from './Specialized/model3dExtra/opensim';
import { sniffMicroscopy } from './Specialized/microscopy/sniff';
import { sniffDataModel } from './Specialized/dataModel/sniff';
import { sniffDevForensic } from './Specialized/devForensic/sniff';
import { sniffEvt } from './Specialized/devArtifact/evt';
import { sniffGameData } from './Specialized/gameData/sniff';
import { sniffEarthSci } from './Specialized/earthSci/sniff';
import { sniffArchive } from './Specialized/archiveSniff/sniff';
import { sniffDemGrid } from './Specialized/geo/usgsDem';
import { sniffScSheet } from './Specialized/scSheet/parse';
import { sniffIon } from './Specialized/binaryJson/sniff';
import { looksLikePgpArmor } from './Specialized/secureData/pgp';
import { looksLikeCanDbc, looksLikeClinicalDocument, looksLikeFreeMind, looksLikeGCodeText, looksLikeKeePass1, looksLikeMagicaVoxel, looksLikeMavlinkLog, looksLikeMelcoEmbroidery, looksLikeMusicMml, looksLikeOpenIoc, looksLikePacketCapture, looksLikePdbText, looksLikePemText, looksLikeResinCtb, looksLikeTrackerModule, looksLikeTrackVis, looksLikeZipPackage } from './Specialized/headSniff';
import { sniffModel3d } from './Specialized/model3d/sniff';
import { isAudioOnlyWebmHead } from '../utils/webmSniff';
import { sniffCae2d } from './Specialized/cae2d/sniff';
import { sniffDcc } from './Specialized/dcc/sniff';
import { looksLikeEmbeddedThumb } from './Specialized/embeddedThumb/sniff';
import { sniffLcov } from './Specialized/devArtifact/coverage';
import { looksLikeSnapGeneFile } from './Specialized/lifeSci/snapgene';
import { sniffMoleculeSim } from './Specialized/molecule/simSniff';
import { sniffTap } from './Specialized/devArtifact/testReport';
import { looksLikeManPage } from './Specialized/docMarkup/roff';
import { looksLikeHobbyData } from './Specialized/hobbyData/sniff';
import { looksLikeSwatchFile } from './Specialized/palette/sniff';
import { sniffTile } from './Specialized/tile/sniff';
import { looksLikeCubeLut } from './Specialized/lut/parse';
import { looksLikeSmiles } from './Specialized/chemDraw/sniff';
import { looksLikeChordPro, sniffCaption, sniffRhythmChart } from './Specialized/chartScore/sniff';
import { looksLikeGraphText } from './Specialized/graphDiagram/textGraphs';
import { looksLikeIntelHex } from './Specialized/embedded/memoryImage';
import { looksLikeDeviceTree } from './Specialized/embedded/deviceTree';
import { looksLikePeakTrace, looksLikeVectorAsc } from './Specialized/embedded/canLog';
import { looksLikeSdfModel } from './Specialized/embedded/robot';
import { isGerberLayer } from './Specialized/circuitFab/gerberSniff';
import { isCircuitDoc } from './Specialized/circuitFab/open';
import { isLogicCapture } from './Specialized/circuitFab/sigrok';
import { chooseFmEngine } from './Audio/FmMusic/fmEngines';
import { looksLikePmd } from './Audio/FmMusic/pmdSniff';
import { sniffIndustrial } from './Specialized/industrial/sniff';
import { isInstrumentSignal } from './Specialized/signalPlot/industrial';
import { looksLikeDirector, looksLikeGimpBrush, looksLikeScribus } from './Specialized/media2/sniff';
import { sniffAudioProject, sniffRecomposer } from './Specialized/audioProject/sniff';
import { sniffDocFormat, sniffGlyphFont } from './Specialized/docFont/sniff';
import { looksLikeGuitarProGpx, looksLikeLottieJson } from './Specialized/animScore/sniff';
import { looksLikeArrowIpc, looksLikeDuckDb, looksLikeJetDatabase, looksLikeRootFile, looksLikeVegaJson } from './Specialized/dataEngine/sniff';
import { sniffHdf5 } from './Specialized/hdf5/sniff';

/** Whether the head of a file (its first `PREVIEW_SNIFF_BYTES`) is the viewer's format. */
export type SniffTest = (head: Uint8Array, filename: string) => boolean;

/** The head as text, for the sniffs that look for a signature in it. */
const headText = (head: Uint8Array) => new TextDecoder().decode(head);

/**
 * The sniffs of the viewers' table (`Registry.tsx`), by the row's id. Many are the first step of the format's parser,
 * so together they are most of the code a preview would load; they are a chunk of their own (`sniffLoader.ts`), read
 * beside the head of a file that has to be looked at. A photo, a video or a PDF opens without them.
 */
export const SNIFF_TESTS: Readonly<Record<string, SniffTest>> = {
    'genomics-track': (head) => looksLikeBigTrack(head),
    devForensic: sniffDevForensic,
    'doc-format': sniffDocFormat,
    'glyph-font': sniffGlyphFont,
    hdf5: (head, name) => sniffHdf5(head, name),
    edf: (head, name) => sniffBiosignal(head, name),
    motionCapture: (head, name) => sniffOpenSim(head, name),
    'msa-alignment': (head) => looksLikeAlignmentFile(head),
    'retro-image': looksLikeRetroImage,
    embroidery: looksLikeMelcoEmbroidery,
    hobbyData: looksLikeHobbyData,
    palette: (head, name) => looksLikeSwatchFile(head, name),
    'tile-graphics': sniffTile,
    lut: (head) => looksLikeCubeLut(head),
    'slice-file': looksLikeResinCtb,
    dataTable: (head) => looksLikeSpssSav(head),
    'data-model': sniffDataModel,
    binaryJson: (head) => sniffIon(head),
    'embedded-image': looksLikeZipPackage,
    'embedded-thumb': looksLikeEmbeddedThumb,
    'brush-tip': (head) => looksLikeGimpBrush(head),
    'layout-doc': (head) => looksLikeScribus(head),
    'project-tree': (head) => looksLikeDirector(head),
    'gerber-layer': (head, name) => isGerberLayer(head, name),
    'circuit-doc': (head, name) => isCircuitDoc(head, name),
    'logic-capture': (head, name) => isLogicCapture(head, name),
    firmware: (head) => looksLikeIntelHex(head),
    hwDescription: (head) => looksLikeDeviceTree(head),
    industrial: (head, name) => sniffIndustrial(head, name),
    signalPlot: (head, name) => isGramsSpc(head, name) || isLasWellLog(head, name) || isInstrumentSignal(head, name),
    automotive: (head, name) => (/\.trc$/i.test(name) ? looksLikePeakTrace(head) : /\.dbc$/i.test(name) ? looksLikeCanDbc(head) : looksLikeVectorAsc(head)),
    robotModel: (head) => looksLikeSdfModel(head),
    flightLog: looksLikeMavlinkLog,
    chemDrawing: (head) => looksLikeSmiles(head),
    chordpro: looksLikeChordPro,
    'rhythm-chart': sniffRhythmChart,
    'score-table': looksLikeMusicMml,
    caption: sniffCaption,
    'network-graph': looksLikeGraphText,
    'audio-project': sniffAudioProject,
    recomposer: (head) => sniffRecomposer(head),
    'pmd-song': (head) => looksLikePmd(head),
    'fm-music': (head, name) => chooseFmEngine(name, head) !== null,
    amf3d: sniffModel3d,
    tracker: looksLikeTrackerModule,
    certificate: looksLikePemText,
    vox: looksLikeMagicaVoxel,
    gameAudio: (head, name) => sniffGameAudio(head, name),
    impulseResponse: (head) => sniffImpulse(head),
    phoneticAnnotation: (head) => sniffAnnotation(head),
    'source-asset': sniffSourceAsset,
    'game-report': sniffGameReport,
    'retro-archive': sniffRetroArchive,
    'fantasy-console': sniffFantasyConsole,
    vensim: (head) => looksLikeVensimMdl(head),
    'ser-video': sniffSer,
    lego: sniffLego,
    tractography: looksLikeTrackVis,
    microscopy: sniffMicroscopy,
    molecule: looksLikePdbText,
    pcap: looksLikePacketCapture,
    sequence: (head) => !looksLikeGameBoyRom(head),
    'eda-ecad': (head, name) => looksLikeEagleBin(head)
        || sniffKicad(name, headText(head)) !== null
        || looksLikeEagle(headText(head)),
    'eda-xschem': (head) => looksLikeXschem(headText(head)),
    coverage: (head) => sniffLcov(head),
    testReport: (head) => sniffTap(head),
    devArtifact: (head) => sniffEvt(head),
    'guitar-pro': (head) => looksLikeGuitarProGpx(head),
    geomap: (head, name) => sniffGeoExtra(head, name),
    demgrid: (head, name) => sniffDemGrid(head, name),
    secureData: (head, name) => (/\.ioc$/i.test(name) ? looksLikeOpenIoc(head) : /\.kdb$/i.test(name) ? looksLikeKeePass1(head) : looksLikePgpArmor(head)),
    healthMessage: looksLikeClinicalDocument,
    cae2d: sniffCae2d,
    'cae2d-odb': sniffCae2d,
    docMarkup: (head) => looksLikeManPage(head),
    mindMap: looksLikeFreeMind,
    'game-data': sniffGameData,
    '3d': sniffModel3d,
    'plasmid-map': (head) => looksLikeSnapGeneFile(head),
    'molecule-sim': sniffMoleculeSim,
    earthSci: (head, name) => sniffEarthSci(head, name),
    'data-engine': (head, name) => (/\.ddb$/i.test(name) ? looksLikeDuckDb(head) : /\.ipc$/i.test(name) ? looksLikeArrowIpc(head) : looksLikeJetDatabase(head)),
    root: (head) => looksLikeRootFile(head),
    gcode: looksLikeGCodeText,
    musicxml: (head) => /<score-(partwise|timewise)\b/.test(headText(head)),
    'abc-score': (head) => looksLikeAbcScore(head),
    dcc: sniffDcc,
    'audio-analysis-webm': (head) => isAudioOnlyWebmHead(head),
    netron: (head) => !/^\uFEFF?\s*(%YAML|fileFormatVersion:)/.test(headText(head)),
    lottie: (head) => looksLikeLottieJson(head),
    vega: (head) => looksLikeVegaJson(head),
    scSheet: (head) => sniffScSheet(head),
    cevioTalk: (head) => looksLikeCevioTalk(headText(head)),
    'archive-listing': sniffArchive,
};
