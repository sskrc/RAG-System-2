import React from 'react';
import { File, FileAudio, Folder } from 'lucide-react';
import type { Inode } from '../../../types';
import { utaformatixIcon, utaformatixInputFormat } from '../../../utils/utaformatixFormats';
import { iconRuleFor, type IconTint } from './fileIconRules';
import { useWebmSound } from '../utils/webmSound';
import styles from './FileIcon.module.css';

interface FileIconProps {
    file: Inode;
    size?: number;
}

const TINTS = {
    eps: styles.eps,
    rust: styles.rust,
    python: styles.python,
    go: styles.go,
    javascript: styles.javascript,
    typescript: styles.typescript,
    notebook: styles.notebook,
    html: styles.html,
    csharp: styles.csharp,
    cpp: styles.cpp,
    script: styles.script,
    assembly: styles.assembly,
    otherCode: styles.otherCode,
    config: styles.config,
    database: styles.database,
    word: styles.word,
    spreadsheet: styles.spreadsheet,
    presentation: styles.presentation,
    pdf: styles.pdf,
    svgImage: styles.svgImage,
    pngImage: styles.pngImage,
    netpbmImage: styles.netpbmImage,
    image: styles.image,
    mkvVideo: styles.mkvVideo,
    aviVideo: styles.aviVideo,
    video: styles.video,
    music: styles.music,
    playlist: styles.playlist,
    audio: styles.audio,
    rom: styles.rom,
    cad: styles.cad,
    mmd: styles.mmd,
    model3d: styles.model3d,
    gcode: styles.gcode,
    scratch: styles.scratch,
    drawio: styles.drawio,
    dicom: styles.dicom,
    circuit: styles.circuit,
    signal: styles.signal,
    molecule: styles.molecule,
    sequence: styles.sequence,
    astronomy: styles.astronomy,
    network: styles.network,
    geo: styles.geo,
    mlModel: styles.mlModel,
    font: styles.font,
    mail: styles.mail,
    calendar: styles.calendar,
    contact: styles.contact,
    certificate: styles.certificate,
    link: styles.link,
    torrent: styles.torrent,
    epub: styles.epub,
    archive: styles.archive,
    disk: styles.disk,
    executable: styles.executable,
    subtitle: styles.subtitle,
    plainText: styles.plainText,
} satisfies Record<IconTint, string>;

const FileIconInner: React.FC<FileIconProps> = ({ file, size = 18 }) => {
    // A `.webm` of sound alone shows as the sound it is, as an mp3 does (webm-audio-only-2026-12-15.md).
    const sound = useWebmSound(file);
    if (!file?.name) return <File size={size} />;
    if (sound) return <FileAudio size={size} className={styles.audio} />;
    if (file.kind === 'Directory') return <Folder size={size} className={styles.folderIcon} />;

    // A vocal-synth project shows its application's picture.
    const format = utaformatixInputFormat(file.name);
    const picture = format ? utaformatixIcon(format) : null;
    if (format && picture) {
        return <img src={picture} alt={format} className={styles.vocalSynthIcon} style={{ width: size, height: size }} />;
    }

    const rule = iconRuleFor(file.name);
    if (!rule) return <File size={size} className={styles.unknown} />;
    const Icon = rule.icon;
    return <Icon size={size} className={TINTS[rule.tint]} />;
};

export const FileIcon = React.memo(FileIconInner);
FileIcon.displayName = 'FileIcon';

export default FileIcon;
