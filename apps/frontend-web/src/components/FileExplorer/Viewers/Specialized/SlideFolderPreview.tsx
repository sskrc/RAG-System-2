import React, { useCallback } from 'react';
import { useFolderReader } from '../Common/useFolderReader';
import MicroscopyPreview from './MicroscopyPreview';
import { openMirax } from './folderData/mirax';
import { openVms } from './folderData/vms';
import type { MicroFile } from './microscopy/types';

// A slide scanner's file that keeps its pictures in neighbouring files: a MIRAX
// `.mrxs` (the folder of the same name beside it) and a Hamamatsu `.vms` (the
// JPEGs named inside it). They are read through the routes of the folder that
// holds the file and shown by the microscopy viewer.

interface SlideFolderPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
    /** The inode number of the folder that holds the file. */
    siblingsIno?: number;
}

const SlideFolderPreview: React.FC<SlideFolderPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid, siblingsIno }) => {
    const reader = useFolderReader({ fileUuid, shareToken, shareParentUuid, listIno: siblingsIno, isFolder: false });
    const open = useCallback(
        (signal: AbortSignal): Promise<MicroFile> => (/\.vms$/i.test(filename) ? openVms(reader, filename, signal) : openMirax(reader, filename, signal)),
        [reader, filename],
    );
    return <MicroscopyPreview fileUuid={fileUuid} filename={filename} shareToken={shareToken} open={open} />;
};

export default SlideFolderPreview;
