import type { PlistValue } from '../../Code/binaryPlist';
import type { FolderReader } from '../../Common/useFolderReader';
import { ForensicError, col, section, type Doc, type Row } from '../devForensic/model';
import { plistDict, readPlist } from './plist';

// A sparse bundle (`x.sparsebundle`, a folder): the disk image Time Machine and
// Disk Utility keep as thousands of band files. `Info.plist` says how big the
// disk is and how big a band is; the bands that exist are the parts that were
// ever written. The file system inside is stored across the bands and needs
// a mount to read, which the browser cannot do, so only the container is shown.

const BANDS_SHOWN = 300;

const scalar = (v: PlistValue | undefined): string => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');

export async function openSparsebundle(reader: FolderReader, signal: AbortSignal): Promise<Doc> {
    const bytes = await reader.readBytes('Info.plist', { signal, maxBytes: 1024 * 1024 });
    const info = bytes ? plistDict(readPlist(bytes)) : null;
    if (!info) throw new ForensicError('notSparsebundle');
    const size = typeof info.size === 'number' ? info.size : 0;
    const bandSize = typeof info['band-size'] === 'number' ? info['band-size'] : 0;
    const bands = (await reader.list('bands', signal)).filter((e) => !e.isDir);
    const used = bands.reduce((sum, band) => sum + band.size, 0);
    const root = await reader.list('', signal);

    const summary: Array<[string, string]> = [];
    const kind = scalar(info['diskimage-bundle-type']);
    if (kind) summary.push(['type', kind]);
    if (size) summary.push(['diskSize', String(size)]);
    if (bandSize) summary.push(['bandSize', String(bandSize)]);
    if (size && bandSize) summary.push(['bandsExpected', String(Math.ceil(size / bandSize))]);
    summary.push(['bandsPresent', String(bands.length)], ['bandsBytes', String(used)]);
    const version = scalar(info['bundle-backingstore-version']);
    if (version) summary.push(['backingVersion', version]);

    // A Time Machine backup keeps which machine it belongs to beside the bands.
    const machineBytes = await reader.readBytes('com.apple.TimeMachine.MachineID.plist', { signal, maxBytes: 1024 * 1024 }).catch(() => null);
    const machine = machineBytes ? plistDict(readPlist(machineBytes)) : null;
    if (machine) {
        for (const key of ['com.apple.backupd.HostUUID', 'VerificationState', 'com.apple.backupd.ModelID']) {
            const v = scalar(machine[key]);
            if (v) summary.push([key === 'VerificationState' ? 'verification' : key.endsWith('HostUUID') ? 'hostUuid' : 'modelId', v]);
        }
    }

    const sortedBands = [...bands].sort((a, b) => (parseInt(a.name, 16) || 0) - (parseInt(b.name, 16) || 0));
    const bandRows: Row[] = sortedBands.slice(0, BANDS_SHOWN).map((band) => ({ cells: [band.name, band.size] }));
    const propertyRows: Row[] = Object.entries(info).flatMap(([k, v]) => (scalar(v) ? [{ cells: [k, scalar(v)] } as Row] : []));
    const fileRows: Row[] = root.map((e) => ({ cells: [e.name, e.isDir ? '' : e.size] }));
    return {
        format: 'sparsebundle',
        summary,
        sections: [
            section('properties', [col('key'), col('value', { mono: true })], propertyRows),
            section('bands', [col('name', { mono: true }), col('size', { num: true })], bandRows, bands.length),
            section('files', [col('name'), col('size', { num: true })], fileRows),
        ],
        notes: ['filesystemNeedsMount'],
    };
}
