import React from 'react';
import { File, Folder, FileCode, Terminal, FileJson, Database, FileImage, FileVideo, FileAudio, FileText, FileArchive, Binary, Gamepad2, Blocks, Box, Printer, Stethoscope, FileSpreadsheet, Presentation, Workflow, Type, Brain, Magnet, BookOpen } from 'lucide-react';
import { isImageFile, isVideoFile, isAudioFile, isRomFile, is3DFile, isGCodeFile, isDicomFile, isDrawioFile, isMmdFile, isScratchFile, isFontFile, isModelFile, isNetpbmFile, isEpsFile, isTorrentFile, isCadFile, isEpubFile } from '../../../utils/fileUtils';
import type { Inode } from '../../../types';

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
    if (file.kind === 'Directory') return <Folder size={size} style={{ color: 'var(--accent-primary)' }} />;

    const ext = file.name.split('.').pop()?.toLowerCase() || '';

    const iconStyle = (color: string) => ({ color });

    // Utaformatix / Vocal Synth Projects
    if (UTAFORMATIX_ICON_MAP[ext]) {
        return (
            <img
                src={`/utaformatix-icons/${UTAFORMATIX_ICON_MAP[ext]}`}
                alt={ext}
                style={{
                    width: size,
                    height: size,
                    objectFit: 'contain',
                    borderRadius: 'var(--radius-1)'
                }}
            />
        );
    }

    // Code
    if (['rs'].includes(ext)) return <FileCode size={size} style={iconStyle('#dea584')} />; // Rust
    if (['py'].includes(ext)) return <FileCode size={size} style={iconStyle('#3572A5')} />; // Python
    if (['go'].includes(ext)) return <FileCode size={size} style={iconStyle('#00ADD8')} />; // Go
    if (['js', 'jsx'].includes(ext)) return <FileCode size={size} style={iconStyle('#f1e05a')} />; // JavaScript
    if (['ts', 'tsx'].includes(ext)) return <FileCode size={size} style={iconStyle('#3178c6')} />; // TypeScript
    if (ext === 'ipynb') return <FileCode size={size} style={iconStyle('#f37626')} />; // Jupyter Notebook
    if (['html', 'htm', 'mhtml'].includes(ext)) return <FileCode size={size} style={iconStyle('#e34c26')} />; // HTML (Orange-Red)
    if (['cs'].includes(ext)) return <FileCode size={size} style={iconStyle('#a179dc')} />; // C#
    if (['c', 'cpp', 'h', 'hpp'].includes(ext)) return <FileCode size={size} style={iconStyle('#f34b7d')} />; // C/C++
    if (['sh', 'bash', 'zsh', 'bat', 'cmd', 'vbs', 'ps1', 'ahk'].includes(ext)) return <Terminal size={size} style={iconStyle('#4ade80')} />; // Scripts
    if (['asm'].includes(ext)) return <FileCode size={size} style={iconStyle('#4ade80')} />; // Assembly
    if (['rs', 'py', 'go', 'js', 'ts', 'jsx', 'tsx', 'c', 'cpp', 'h', 'hpp', 'sql', 'rb', 'php', 'swift', 'kt', 'tlh', 'cs', 'asm'].includes(ext)) return <FileCode size={size} style={iconStyle('#6366f1')} />;

    // Config & Data
    if (['json', 'toml', 'yaml', 'yml', 'xml', 'conf', 'ini', 'htaccess', 'config', 'user'].includes(ext)) return <FileJson size={size} style={iconStyle('#9ca3af')} />;
    if (['db', 'sqlite', 'sql'].includes(ext)) return <Database size={size} style={iconStyle('#60a5fa')} />;

    // Media
    if (isImageFile(file.name) || isNetpbmFile(file.name)) {
        let color = '#ec4899'; // Default Pink
        if (ext === 'svg') color = '#f97316'; // Orange for SVG
        if (ext === 'png') color = '#3b82f6'; // Blue for PNG
        if (isNetpbmFile(file.name)) color = '#06b6d4'; // Cyan for Netpbm
        return <FileImage size={size} style={iconStyle(color)} />;
    }
    if (isVideoFile(file.name)) {
        let color = '#ef4444'; // Default Red
        if (ext === 'mkv') color = '#06b6d4'; // Cyan for MKV
        if (ext === 'avi') color = '#8b5cf6'; // Violet for AVI
        return <FileVideo size={size} style={iconStyle(color)} />;
    }
    if (isAudioFile(file.name)) {
        return <FileAudio size={size} style={iconStyle('#a855f7')} />;
    }

    if (isRomFile(file.name)) {
        return <Gamepad2 size={size} style={iconStyle('#34d399')} />;
    }

    // 3D Models
    if (isCadFile(file.name)) {
        return <Box size={size} style={iconStyle('#38bdf8')} />;
    }

    if (is3DFile(file.name)) {
        return <Box size={size} style={iconStyle('#06b6d4')} />;
    }

    if (isMmdFile(file.name)) {
        return <Box size={size} style={iconStyle('#2dd4bf')} />; // Teal for MMD
    }

    // Block programming, not a console title: Gamepad2 read as "a game" and
    // lumped Scratch projects in with the emulator ROMs above.
    if (isScratchFile(file.name)) {
        return <Blocks size={size} style={iconStyle('#f59e0b')} />; // Scratch orange
    }

    // G-Code
    if (isGCodeFile(file.name)) {
        return <Printer size={size} style={iconStyle('#f97316')} />;
    }

    // Documents & Office
    if (['doc', 'docx', 'docm', 'dotx', 'dotm', 'odt'].includes(ext)) return <FileText size={size} style={iconStyle('#2b579a')} />; // Word Blue
    if (['xls', 'xlsx', 'xlsm', 'xltx', 'xltm', 'xlsb', 'ods', 'csv'].includes(ext)) return <FileSpreadsheet size={size} style={iconStyle('#217346')} />; // Excel Green
    if (['ppt', 'pptx', 'pptm', 'potx', 'potm', 'ppsx', 'odp'].includes(ext)) return <Presentation size={size} style={iconStyle('#d24726')} />; // PowerPoint Orange/Red
    if (['pdf'].includes(ext)) return <FileText size={size} style={iconStyle('#f87171')} />; // PDF Red
    if (['md', 'txt', 'rtf'].includes(ext)) return <FileText size={size} style={iconStyle('#94a3b8')} />;

    if (isDicomFile(file.name)) {
        return <Stethoscope size={size} style={iconStyle('#10b981')} />;
    }

    if (isDrawioFile(file.name)) {
        return <Workflow size={size} style={iconStyle('#f97316')} />;
    }

    if (isFontFile(file.name)) {
        return <Type size={size} style={iconStyle('#6366f1')} />; // Indigo for Fonts
    }

    // ML Models / AI
    if (isModelFile(file.name)) {
        return <Brain size={size} style={iconStyle('#22d3ee')} />; // Cyan-400 for AI
    }

    // Archives & Torrent
    if (isTorrentFile(file.name)) return <Magnet size={size} style={iconStyle('#34d399')} />; // Green for Torrent
    if (isEpubFile(file.name)) return <BookOpen size={size} style={iconStyle('#60a5fa')} />; // Blue for EPUB
    if (['zip', 'rar', 'tar', 'gz', '7z', 'xz', 'ace', 'lzh', 'lha'].includes(ext)) return <FileArchive size={size} style={iconStyle('#eab308')} />;

    // EPS
    if (isEpsFile(file.name)) return <FileImage size={size} style={iconStyle('#ef4444')} />; // Red for EPS

    // Executables
    if (['exe', 'bin', 'app', 'so', 'dll'].includes(ext)) return <Binary size={size} style={iconStyle('#10b981')} />;

    // Fallback
    return <File size={size} style={iconStyle('var(--text-secondary)')} />;
};

export const FileIcon = React.memo(FileIconInner);
FileIcon.displayName = 'FileIcon';

export default FileIcon;
