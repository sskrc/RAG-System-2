import { utf8, type Doc } from './doc';

// Which parser a file name selects, and the parse itself. The parsers are
// loaded on demand so that pkijs and the others only cost when a file of that
// kind is opened.

type Format = 'keystore' | 'pki' | 'pgp' | 'ppk' | 'knownHosts' | 'jwt' | 'keepass' | 'vpn' | 'shortcut' | 'rules' | 'zone';

const BY_EXTENSION: Record<string, Format> = {
    pfx: 'keystore', p12: 'keystore', jks: 'keystore', keystore: 'keystore', bks: 'keystore',
    crl: 'pki', p7b: 'pki', p7c: 'pki', p7s: 'pki', p7m: 'pki', ocsp: 'pki',
    gpg: 'pgp', pgp: 'pgp', kbx: 'pgp', asc: 'pgp',
    ppk: 'ppk', jwt: 'jwt', kdbx: 'keepass', kdb: 'keepass', '1pux': 'keepass',
    ovpn: 'vpn', wg: 'vpn', lnk: 'shortcut', desktop: 'shortcut', webloc: 'shortcut',
    yar: 'rules', yara: 'rules', sigma: 'rules', stix: 'rules', ioc: 'rules', zone: 'zone',
};

const formatOf = (filename: string): Format | null => {
    const base = filename.toLowerCase().split('/').pop() ?? '';
    if (base === 'known_hosts') return 'knownHosts';
    return BY_EXTENSION[base.split('.').pop() ?? ''] ?? null;
};

export const loadDoc = async (filename: string, bytes: Uint8Array, password: string | null): Promise<Doc> => {
    switch (formatOf(filename)) {
        case 'keystore': return (await import('./keystore')).parseKeystore(bytes, password);
        case 'pki': return (await import('./pkiMessage')).parsePkiMessage(bytes, filename);
        case 'pgp': return (await import('./pgp')).parsePgp(bytes, filename);
        case 'ppk': return (await import('./ssh')).parsePpk(bytes);
        case 'knownHosts': return (await import('./ssh')).parseKnownHosts(bytes);
        case 'jwt': return (await import('./jwt')).parseJwt(bytes);
        case 'keepass': return (await import('./keepass')).parseKeepass(bytes, filename);
        case 'vpn': return (await import('./vpn')).parseVpn(bytes);
        case 'shortcut': return (await import('./shortcut')).parseShortcut(bytes, filename);
        case 'rules': return (await import('./rules')).parseRules(bytes, filename);
        case 'zone': {
            const doc = (await import('./zone')).parseZone(bytes);
            return { ...doc, raw: utf8(bytes.subarray(0, 1_000_000)) };
        }
        default: throw new Error('unsupported');
    }
};
