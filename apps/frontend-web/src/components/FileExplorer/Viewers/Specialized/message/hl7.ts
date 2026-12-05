import { utf8, FormatError } from '../secureData/doc';

// HL7 v2 (pipe-delimited): segments, fields, repetitions, components and
// sub-components as a tree, with names for the common segments and the first
// fields of the ones people read most.

export interface TreeNode {
    label: string;
    value?: string;
    hint?: string;
    children?: TreeNode[];
}

export interface Hl7Message {
    summary: [string, string][];
    segments: TreeNode[];
}

const SEGMENTS: Record<string, string> = {
    MSH: 'Message Header', MSA: 'Message Acknowledgment', ERR: 'Error', EVN: 'Event Type', PID: 'Patient Identification',
    PD1: 'Patient Additional Demographic', NK1: 'Next of Kin', PV1: 'Patient Visit', PV2: 'Patient Visit - Additional',
    ORC: 'Common Order', OBR: 'Observation Request', OBX: 'Observation/Result', NTE: 'Notes and Comments',
    AL1: 'Patient Allergy', DG1: 'Diagnosis', PR1: 'Procedures', IN1: 'Insurance', IN2: 'Insurance Additional',
    GT1: 'Guarantor', RXA: 'Pharmacy Administration', RXE: 'Pharmacy Encoded Order', RXO: 'Pharmacy Order',
    RXR: 'Pharmacy Route', SCH: 'Scheduling Activity', AIS: 'Appointment Information - Service', TXA: 'Transcription Document Header',
    MRG: 'Merge Patient Information', QRD: 'Query Definition', QRF: 'Query Filter', QPD: 'Query Parameter Definition',
    RCP: 'Response Control Parameter', DSC: 'Continuation Pointer', SFT: 'Software Segment', FHS: 'File Header', FTS: 'File Trailer',
    BHS: 'Batch Header', BTS: 'Batch Trailer', ZPI: 'Z-segment (local)',
};

const FIELDS: Record<string, string[]> = {
    MSH: ['Field Separator', 'Encoding Characters', 'Sending Application', 'Sending Facility', 'Receiving Application', 'Receiving Facility', 'Date/Time of Message', 'Security', 'Message Type', 'Message Control ID', 'Processing ID', 'Version ID'],
    PID: ['Set ID', 'Patient ID', 'Patient Identifier List', 'Alternate Patient ID', 'Patient Name', "Mother's Maiden Name", 'Date/Time of Birth', 'Administrative Sex', 'Patient Alias', 'Race', 'Patient Address', 'County Code', 'Phone Number - Home', 'Phone Number - Business'],
    PV1: ['Set ID', 'Patient Class', 'Assigned Patient Location', 'Admission Type', 'Preadmit Number', 'Prior Patient Location', 'Attending Doctor', 'Referring Doctor', 'Consulting Doctor', 'Hospital Service'],
    OBR: ['Set ID', 'Placer Order Number', 'Filler Order Number', 'Universal Service ID', 'Priority', 'Requested Date/Time', 'Observation Date/Time'],
    OBX: ['Set ID', 'Value Type', 'Observation Identifier', 'Observation Sub-ID', 'Observation Value', 'Units', 'References Range', 'Abnormal Flags', 'Probability', 'Nature of Abnormal Test', 'Observation Result Status'],
    ORC: ['Order Control', 'Placer Order Number', 'Filler Order Number', 'Placer Group Number', 'Order Status'],
    MSA: ['Acknowledgment Code', 'Message Control ID', 'Text Message'],
};

const MAX_SEGMENTS = 20000;

const unescapeHl7 = (s: string, esc: string, sep: { f: string; c: string; r: string; s: string }): string => {
    if (!s.includes(esc)) return s;
    return s.replace(new RegExp(`\\${esc}([A-Za-z.]\\w*?)\\${esc}`, 'g'), (_, code: string) => {
        switch (code) {
            case 'F': return sep.f;
            case 'S': return sep.c;
            case 'T': return sep.s;
            case 'R': return sep.r;
            case 'E': return esc;
            case '.br': return '\n';
            default: return `${esc}${code}${esc}`;
        }
    });
};

export const parseHl7 = (bytes: Uint8Array): Hl7Message[] => {
    const text = utf8(bytes.subarray(0, Math.min(bytes.length, 16_000_000))).replace(/^\uFEFF/, '');
    const lines = text.split(/\r\n|\r|\n/).filter((l) => l.trim() !== '');
    if (lines.length === 0 || !/^(MSH|FHS|BHS)[^A-Za-z0-9]/.test(lines[0])) throw new FormatError('hl7');
    const messages: Hl7Message[] = [];
    let current: Hl7Message | null = null;
    let sep = { f: '|', c: '^', r: '~', s: '&' };
    let esc = '\\';
    for (const line of lines.slice(0, MAX_SEGMENTS)) {
        const name = line.slice(0, 3);
        if (name === 'MSH') {
            const f = line[3];
            const enc = line.slice(4, line.indexOf(f, 4) < 0 ? 8 : line.indexOf(f, 4));
            sep = { f, c: enc[0] ?? '^', r: enc[1] ?? '~', s: enc[3] ?? '&' };
            esc = enc[2] ?? '\\';
            current = { summary: [], segments: [] };
            messages.push(current);
        }
        if (!current) { current = { summary: [], segments: [] }; messages.push(current); }
        const parts = line.split(sep.f);
        const names = FIELDS[name] ?? [];
        const children: TreeNode[] = [];
        const offset = name === 'MSH' ? 1 : 0;
        if (name === 'MSH') {
            children.push({ label: 'MSH-1', hint: names[0], value: sep.f });
        }
        parts.slice(1).forEach((field, i) => {
            if (field === '') return;
            const n = i + 1 + offset;
            if (name === 'MSH' && n === 2) {
                children.push({ label: 'MSH-2', hint: names[1], value: field });
                return;
            }
            const reps = field.split(sep.r);
            const repNodes = reps.map((rep, ri) => {
                const comps = rep.split(sep.c);
                if (comps.length === 1 && !rep.includes(sep.s)) {
                    return { label: reps.length > 1 ? `[${ri + 1}]` : '', value: unescapeHl7(rep, esc, sep) } as TreeNode;
                }
                return {
                    label: reps.length > 1 ? `[${ri + 1}]` : '',
                    value: comps.map((c) => unescapeHl7(c, esc, sep)).join(sep.c),
                    children: comps.map((c, ci): TreeNode => {
                        const subs = c.split(sep.s);
                        return subs.length > 1
                            ? { label: `${name}-${n}.${ci + 1}`, children: subs.map((x, si) => ({ label: `.${si + 1}`, value: unescapeHl7(x, esc, sep) })) }
                            : { label: `${name}-${n}.${ci + 1}`, value: unescapeHl7(c, esc, sep) };
                    }).filter((c) => c.value !== '' || c.children),
                } as TreeNode;
            });
            if (repNodes.length === 1 && !repNodes[0].children) {
                children.push({ label: `${name}-${n}`, hint: names[n - 1], value: repNodes[0].value });
            } else if (repNodes.length === 1) {
                children.push({ label: `${name}-${n}`, hint: names[n - 1], value: repNodes[0].value, children: repNodes[0].children });
            } else {
                children.push({ label: `${name}-${n}`, hint: names[n - 1], children: repNodes.map((r) => ({ ...r, label: r.label })) });
            }
        });
        current.segments.push({ label: name, hint: SEGMENTS[name], value: undefined, children });
        if (name === 'MSH') {
            const get = (n: number): string => (parts[n - 1] ?? '').split(sep.r)[0].split(sep.c).join(' ^ ');
            current.summary.push(
                ['messageType', get(9)], ['sendingApp', get(3)], ['sendingFacility', get(4)], ['receivingApp', get(5)],
                ['receivingFacility', get(6)], ['messageTime', get(7)], ['controlId', get(10)], ['version', get(12)],
            );
            current.summary = current.summary.filter(([, v]) => v !== '');
        }
    }
    return messages;
};
