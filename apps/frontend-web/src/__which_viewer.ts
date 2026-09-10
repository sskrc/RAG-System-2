import { VIEWER_REGISTRY } from './components/FileExplorer/Viewers/Registry';
const names = ['demo.sch', 'demo.brd', 'demo.kicad_pcb', 'demo.kicad_sch', 'demo.net', 'demo.lib', 'demo.sym'];
for (const n of names) {
    const hits = VIEWER_REGISTRY.filter(v => v.test(n, undefined));
    console.log(n.padEnd(20), hits.length ? hits.map(h => h.id).join(' > ') : '(no viewer)');
}
