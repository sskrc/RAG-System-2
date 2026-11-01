import { hasKind } from '@rag-system/ui-kit/utils/fileExtensions';
import { getRomSystem, isArchiveFile, isPotentiallyRom, isRomFile } from '@rag-system/ui-kit/utils/fileUtils';

/** How the user chose to open the file, when not as the file would open by itself. */
export type OpenAs = 'emulator';

/** The `.zip` suffix: a ROM set when the server finds one inside, a plain archive otherwise. */
const isZipName = (name: string) => name.toLowerCase().endsWith('.zip');

/** The server is asked what a file holds (`rom-detect`) only for a name that may be a ROM set. */
export const mayHoldRomSet = isZipName;

/** The emulator is offered ("play in the emulator") for these: a file that may be a ROM, and a zip that may hold one. */
export const canOpenAsEmulator = (name: string) => isPotentiallyRom(name) || isZipName(name);

/** The system a zip that is not a ROM set by itself is run as when the user asks for the emulator. */
const FORCED_ZIP_SYSTEM = 'mame2003_plus';

/** What a file that is a container, or may be a ROM, opens as. */
export type ArchiveRoute =
  /** A comic's pages (`.cbz`): a viewer of its own. */
  | 'comic'
  /** A format that is a zip with a flattened preview image inside (Krita, iWork, Sketch...): a viewer of its own. */
  | 'embedded-preview'
  /** A Gerber set: the board, drawn from the layers. */
  | 'gerber'
  /** A ROM, or a zip holding one: the emulator. */
  | 'emulator'
  /** Any other archive: its listing. */
  | 'listing'
  /** Not one of these. */
  | 'none';

export interface ArchiveRouteInput {
  filename: string;
  /** What the server found in the archive (`archive_type` of the rich metadata). */
  archiveType: string | null | undefined;
  /** The system the server named for the zip's contents (`rom-detect`), or null. */
  detectedZipSystem: string | null;
  openAs?: OpenAs;
}

export interface ArchiveRouting {
  route: ArchiveRoute;
  /** The emulator's system, for the `emulator` route (null when the file names none). */
  emulatorSystem: string | null;
}

/**
 * What the file is, once its container is told apart: the one place that
 * decides it. Four routes used to decide it apart, each on its own facts: the
 * comic and the embedded-preview formats by extension in the registry, a
 * Gerber set by the server's `archive_type` in the overlay and the sidebar,
 * a ROM set by `rom-detect` and the emulator switch in the overlay (AR-86).
 *
 * What decides is the file (its extension, what the server found inside) and
 * how it was asked to open (`openAs`), never who opened the preview. A Gerber
 * set is never run as a ROM. The comic and embedded-preview answers are the
 * kinds the registry's rows for them take (`archiveRoute.test.ts` holds the two
 * to each other).
 */
export const routeArchive = ({ filename, archiveType, detectedZipSystem, openAs }: ArchiveRouteInput): ArchiveRouting => {
  const answer = (route: ArchiveRoute, emulatorSystem: string | null = null): ArchiveRouting => ({ route, emulatorSystem });
  if (hasKind(filename, 'comicArchive')) return answer('comic');
  if (hasKind(filename, 'embeddedPreview')) return answer('embedded-preview');
  const archive = isArchiveFile(filename);
  if (archive && archiveType === 'gerber') return answer('gerber');
  const asked = openAs === 'emulator';
  if (isRomFile(filename)) return answer('emulator', getRomSystem(filename));
  if (isZipName(filename)) {
    const system = detectedZipSystem || (asked ? FORCED_ZIP_SYSTEM : null);
    if (system) return answer('emulator', system);
  } else if (isPotentiallyRom(filename) && asked) {
    return answer('emulator', getRomSystem(filename));
  }
  return answer(archive ? 'listing' : 'none');
};
