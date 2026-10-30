import { getRomSystem, isPotentiallyRom, isRomFile } from '../../../utils/fileUtils';

/** How the user chose to open the file, when not as the file would open by itself. */
export type OpenAs = 'emulator';

/** The `.zip` suffix: a ROM set when the server finds one inside, a plain archive otherwise. */
const isZipName = (name: string) => name.toLowerCase().endsWith('.zip');

/** The emulator is offered ("play in the emulator") for these: a file that may be a ROM, and a zip that may hold one. */
export const canOpenAsEmulator = (name: string) => isPotentiallyRom(name) || isZipName(name);

/** The system a `.zip` that is not a ROM set by itself is run as when the user asks for the emulator. */
const FORCED_ZIP_SYSTEM = 'mame2003_plus';

interface EmulatorInput {
  filename: string;
  /** The archive is a Gerber set: it opens as the board, never as a ROM. */
  gerberArchive: boolean;
  /** The system the server named for the zip's contents (`rom-detect`), or null. */
  detectedZipSystem: string | null;
  openAs?: OpenAs;
}

/**
 * Whether the file runs in the emulator, and as which system: decided by the
 * file (a ROM's extension, a zip the server found ROMs in) and by how it was
 * asked to open (`openAs`), never by who opened the preview.
 */
export const chooseEmulator = ({ filename, gerberArchive, detectedZipSystem, openAs }: EmulatorInput): { use: boolean; system: string | null } => {
  if (gerberArchive) return { use: false, system: null };
  const asked = openAs === 'emulator';
  if (isRomFile(filename)) return { use: true, system: getRomSystem(filename) };
  if (isZipName(filename)) {
    const system = detectedZipSystem || (asked ? FORCED_ZIP_SYSTEM : null);
    return system ? { use: true, system } : { use: false, system: null };
  }
  if (isPotentiallyRom(filename) && asked) return { use: true, system: getRomSystem(filename) };
  return { use: false, system: null };
};
