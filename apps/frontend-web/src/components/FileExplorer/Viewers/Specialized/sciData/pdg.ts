/** Particle names for the PDG Monte Carlo numbering (the ones events and SLHA files are made of). */

const NAMES: Record<number, string> = Object.assign(Object.create(null) as Record<number, string>, {
    1: 'd', 2: 'u', 3: 's', 4: 'c', 5: 'b', 6: 't', 7: "b'", 8: "t'",
    11: 'e-', 12: 'nu_e', 13: 'mu-', 14: 'nu_mu', 15: 'tau-', 16: 'nu_tau',
    21: 'g', 22: 'gamma', 23: 'Z0', 24: 'W+', 25: 'h0', 35: 'H0', 36: 'A0', 37: 'H+',
    111: 'pi0', 211: 'pi+', 221: 'eta', 113: 'rho0', 213: 'rho+', 223: 'omega', 331: "eta'", 333: 'phi',
    130: 'K0_L', 310: 'K0_S', 311: 'K0', 321: 'K+', 313: 'K*0', 323: 'K*+',
    411: 'D+', 421: 'D0', 431: 'D_s+', 413: 'D*+', 423: 'D*0',
    511: 'B0', 521: 'B+', 531: 'B_s0', 541: 'B_c+', 513: 'B*0', 523: 'B*+',
    441: 'eta_c', 443: 'J/psi', 553: 'Upsilon', 551: 'eta_b',
    2112: 'n0', 2212: 'p+', 2224: 'Delta++', 2214: 'Delta+', 2114: 'Delta0', 1114: 'Delta-',
    3122: 'Lambda0', 3222: 'Sigma+', 3212: 'Sigma0', 3112: 'Sigma-', 3322: 'Xi0', 3312: 'Xi-', 3334: 'Omega-',
    4122: 'Lambda_c+', 5122: 'Lambda_b0',
    1000001: '~d_L', 1000002: '~u_L', 1000003: '~s_L', 1000004: '~c_L', 1000005: '~b_1', 1000006: '~t_1',
    1000011: '~e_L-', 1000012: '~nu_eL', 1000013: '~mu_L-', 1000014: '~nu_muL', 1000015: '~tau_1-', 1000016: '~nu_tauL',
    1000021: '~g', 1000022: '~chi_10', 1000023: '~chi_20', 1000024: '~chi_1+', 1000025: '~chi_30', 1000035: '~chi_40', 1000037: '~chi_2+',
    1000039: '~G',
    2000001: '~d_R', 2000002: '~u_R', 2000003: '~s_R', 2000004: '~c_R', 2000005: '~b_2', 2000006: '~t_2',
    2000011: '~e_R-', 2000013: '~mu_R-', 2000015: '~tau_2-',
    90: 'system', 91: 'cluster', 92: 'string', 93: 'indep.', 94: 'CMshower', 2101: 'ud_0', 2103: 'ud_1', 2203: 'uu_1', 1103: 'dd_1',
});

/** `name` for `id` (the antiparticle is `~`-less `-name` only where the table has no entry of its own). */
export function pdgName(id: number): string {
    const direct = NAMES[id];
    if (direct) return direct;
    const anti = NAMES[-id];
    if (anti) {
        if (anti.endsWith('+')) return `${anti.slice(0, -1)}-`;
        if (anti.endsWith('-')) return `${anti.slice(0, -1)}+`;
        return `${anti}~`;
    }
    return String(id);
}
