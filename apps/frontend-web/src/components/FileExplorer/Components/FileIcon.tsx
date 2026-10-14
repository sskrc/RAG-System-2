import React from 'react';
import { File, Folder, FileCode, Terminal, FileJson, Database, FileImage, FileVideo, FileAudio, FileText, FileArchive, Binary, Gamepad2, Blocks, Box, Printer, Stethoscope, FileSpreadsheet, Presentation, Workflow, Type, Brain, Magnet, BookOpen } from 'lucide-react';
import { isImageFile, isVideoFile, isAudioFile, isRomFile, is3DFile, isGCodeFile, isDicomFile, isDrawioFile, isMmdFile, isScratchFile, isFontFile, isModelFile, isNetpbmFile, isEpsFile, isTorrentFile, isCadFile, isEpubFile } from '../../../utils/fileUtils';
import type { Inode } from '../../../types';
import styles from './FileIcon.module.css';

interface FileIconProps {
    file: Inode;
    size?: number;
}

const UTAFORMATIX_ICON_MAP: Record<string, string> = {
    'vsqx': 'vocaloid4.png',
    'vpr': 'vocaloid5.png',
    'vsq': 'vocaloid2.png',
    'svp': 'svr2.png',
    's5p': 'svr1.png',
    'ust': 'utau.png',
    'ustx': 'openutau.png',
    'dv': 'dv.png',
    'mid': 'midi.png',
    'midi': 'midi.png',
    'ufdata': 'ufdata.png',
    'ccs': 'cevio.png',
    'tssln': 'voisona.png',
};

const FileIconInner: React.FC<FileIconProps> = ({ file, size = 18 }) => {
    if (!file?.name) return <File size={size} />;
    if (file.kind === 'Directory') return <Folder size={size} className={styles.folderIcon} />;

    const ext = file.name.split('.').pop()?.toLowerCase() || '';

    // Utaformatix / Vocal Synth Projects
    if (UTAFORMATIX_ICON_MAP[ext]) {
        return (
            <img
                src={`/utaformatix-icons/${UTAFORMATIX_ICON_MAP[ext]}`}
                alt={ext}
                className={styles.vocalSynthIcon}
                style={{
                    width: size,
                    height: size
                }}
            />
        );
    }

    // Code
    if (['rs'].includes(ext)) return <FileCode size={size} className={styles.rust} />;
    if (['py'].includes(ext)) return <FileCode size={size} className={styles.python} />;
    if (['go'].includes(ext)) return <FileCode size={size} className={styles.go} />;
    if (['js', 'jsx'].includes(ext)) return <FileCode size={size} className={styles.javascript} />;
    if (['ts', 'tsx'].includes(ext)) return <FileCode size={size} className={styles.typescript} />;
    if (ext === 'ipynb') return <FileCode size={size} className={styles.notebook} />;
    if (['html', 'htm', 'mhtml'].includes(ext)) return <FileCode size={size} className={styles.html} />;
    if (['cs'].includes(ext)) return <FileCode size={size} className={styles.csharp} />;
    if (['c', 'cpp', 'h', 'hpp'].includes(ext)) return <FileCode size={size} className={styles.cpp} />;
    if (['sh', 'bash', 'zsh', 'bat', 'cmd', 'vbs', 'ps1', 'ahk'].includes(ext)) return <Terminal size={size} className={styles.script} />;
    if (['asm'].includes(ext)) return <FileCode size={size} className={styles.assembly} />;
    if (['rs', 'py', 'go', 'js', 'ts', 'jsx', 'tsx', 'c', 'cpp', 'h', 'hpp', 'sql', 'rb', 'php', 'swift', 'kt', 'tlh', 'cs', 'asm'].includes(ext)) return <FileCode size={size} className={styles.otherCode} />;

    // Config & Data
    if (['json', 'toml', 'yaml', 'yml', 'xml', 'conf', 'ini', 'htaccess', 'config', 'user'].includes(ext)) return <FileJson size={size} className={styles.config} />;
    if (['db', 'sqlite', 'sql'].includes(ext)) return <Database size={size} className={styles.database} />;

    // Media
    if (isImageFile(file.name) || isNetpbmFile(file.name)) {
        let tint = styles.image;
        if (ext === 'svg') tint = styles.svgImage;
        if (ext === 'png') tint = styles.pngImage;
        if (isNetpbmFile(file.name)) tint = styles.netpbmImage;
        return <FileImage size={size} className={tint} />;
    }
    if (isVideoFile(file.name)) {
        let tint = styles.video;
        if (ext === 'mkv') tint = styles.mkvVideo;
        if (ext === 'avi') tint = styles.aviVideo;
        return <FileVideo size={size} className={tint} />;
    }
    if (isAudioFile(file.name)) {
        return <FileAudio size={size} className={styles.audio} />;
    }

    if (isRomFile(file.name)) {
        return <Gamepad2 size={size} className={styles.rom} />;
    }

    // 3D Models
    if (isCadFile(file.name)) {
        return <Box size={size} className={styles.cad} />;
    }

    if (is3DFile(file.name)) {
        return <Box size={size} className={styles.model3d} />;
    }

    if (isMmdFile(file.name)) {
        return <Box size={size} className={styles.mmd} />;
    }

    // Block programming, not a console title: Gamepad2 read as "a game" and
    // lumped Scratch projects in with the emulator ROMs above.
    if (isScratchFile(file.name)) {
        return <Blocks size={size} className={styles.scratch} />;
    }

    // G-Code
    if (isGCodeFile(file.name)) {
        return <Printer size={size} className={styles.gcode} />;
    }

    // Documents & Office
    if (['doc', 'docx', 'docm', 'dotx', 'dotm', 'odt'].includes(ext)) return <FileText size={size} className={styles.word} />;
    if (['xls', 'xlsx', 'xlsm', 'xltx', 'xltm', 'xlsb', 'ods', 'csv'].includes(ext)) return <FileSpreadsheet size={size} className={styles.spreadsheet} />;
    if (['ppt', 'pptx', 'pptm', 'potx', 'potm', 'ppsx', 'odp'].includes(ext)) return <Presentation size={size} className={styles.presentation} />;
    if (['pdf'].includes(ext)) return <FileText size={size} className={styles.pdf} />;
    if (['md', 'txt', 'rtf'].includes(ext)) return <FileText size={size} className={styles.plainText} />;

    if (isDicomFile(file.name)) {
        return <Stethoscope size={size} className={styles.dicom} />;
    }

    if (isDrawioFile(file.name)) {
        return <Workflow size={size} className={styles.drawio} />;
    }

    if (isFontFile(file.name)) {
        return <Type size={size} className={styles.font} />;
    }

    // ML Models / AI
    if (isModelFile(file.name)) {
        return <Brain size={size} className={styles.mlModel} />;
    }

    // Archives & Torrent
    if (isTorrentFile(file.name)) return <Magnet size={size} className={styles.torrent} />;
    if (isEpubFile(file.name)) return <BookOpen size={size} className={styles.epub} />;
    if (['zip', 'rar', 'tar', 'gz', '7z', 'xz', 'ace', 'lzh', 'lha'].includes(ext)) return <FileArchive size={size} className={styles.archive} />;

    // EPS
    if (isEpsFile(file.name)) return <FileImage size={size} className={styles.eps} />;

    // Executables
    if (['exe', 'bin', 'app', 'so', 'dll'].includes(ext)) return <Binary size={size} className={styles.executable} />;

    // Fallback
    return <File size={size} className={styles.unknown} />;
};

export const FileIcon = React.memo(FileIconInner);
FileIcon.displayName = 'FileIcon';

export default FileIcon;
