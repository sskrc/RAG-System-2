import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { packageRoot } from './sourceRoots';

// A function or constant is exported only when another file uses it (AR-116).
// An export nobody else imports reads as a door other modules go through, and
// it is not: the next reader looks for a caller that does not exist.
//
// What stays exported without another file's use:
//  - a default export (React.lazy and the registry import it with no name);
//  - types and interfaces (they cost nothing at run time);
//  - generated files (`*.generated.ts`);
//  - what a test file uses (a door kept for the test, like `sameSubject`).
// Uses are found by the compiler's own symbol resolution, so a dynamic
// `import()` followed by a property read counts the same as an import.

//
// The packages' sources are read with the app's (below). What a package exports
// for the apps that take it is the package's door, used or not by this app: the
// ones this app does not use are named here, each with why it is a door.
const PACKAGE_DOORS: Readonly<Record<string, string>> = {
    '@sskrc/chat-ui/src/chatMessages.ts: appFileOf': 'how an app reads one row of its own tool the way the chat does (the list\'s reader beside it uses it)',
};

// The extension tables are the app's own now (src/utils/{fileExtensions,fileUtils,
// utaformatixFormats}.ts, ui-kit-dissolution-u4a-2026-11-14.md). The kit
// package still carries the same three files, which only chat-ui reads (three
// functions of fileUtils); the app reads none of them any more, so the rest of
// their exports are unused here. The files go with the kit's sources.
const KIT_COPIES_OF_APP_TABLES = ['fileExtensions', 'fileUtils', 'utaformatixFormats'].map((name) => `/@sskrc/ui-kit/src/utils/${name}.ts`);

const root = fileURLToPath(new URL('../..', import.meta.url));
const isTest = (file: string) => /(\.test\.|\.spec\.|__tests__\/|\/test\/)/.test(file);

const findUnusedExports = (): string[] => {
    const configPath = path.join(root, 'tsconfig.app.json');
    const parsed = ts.getParsedCommandLineOfConfigFile(
        configPath,
        {},
        {
            ...ts.sys,
            onUnRecoverableConfigFileDiagnostic: (d) => {
                throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
            },
        },
    );
    if (!parsed) throw new Error('tsconfig.app.json did not parse');
    // All of the kit and of the chat are roots of the program: a file of theirs
    // that no app imports is as unused as one of the app's, and their own tests
    // are the users of what only they call.
    const packageFiles = ['ui-kit', 'chat-ui'].flatMap((name) => ts.sys.readDirectory(path.join(packageRoot(`@sskrc/${name}`, name === 'ui-kit' ? 'assets/theme-init.js' : 'assets/simulation-frame.html'), 'src'), ['.ts', '.tsx']));
    const program = ts.createProgram([...parsed.fileNames, ...packageFiles], parsed.options);
    const checker = program.getTypeChecker();
    const srcDir = path.join(root, 'src') + path.sep;
    // The packages' files are read too: what only a package's own modules use
    // is as unused as it is in the app, and an app's use of an export counts.
    const packageDirs = ['ui-kit', 'chat-ui'].map((name) => path.join(packageRoot(`@sskrc/${name}`, name === 'ui-kit' ? 'assets/theme-init.js' : 'assets/simulation-frame.html'), 'src') + path.sep);
    const sources = program.getSourceFiles().filter((f) => (f.fileName.startsWith(srcDir) || packageDirs.some((dir) => f.fileName.startsWith(dir))) && !f.isDeclarationFile && !KIT_COPIES_OF_APP_TABLES.some((copy) => f.fileName.endsWith(copy)));

    // Declaration node -> the files that name it.
    const usedIn = new Map<ts.Node, Set<string>>();
    const record = (symbol: ts.Symbol | undefined, file: string) => {
        for (const decl of symbol?.declarations ?? []) {
            let files = usedIn.get(decl);
            if (!files) usedIn.set(decl, (files = new Set()));
            files.add(file);
        }
    };
    for (const sf of sources) {
        const visit = (node: ts.Node) => {
            if (ts.isIdentifier(node)) {
                const symbol = checker.getSymbolAtLocation(node);
                record(symbol, sf.fileName);
                if (symbol && symbol.flags & ts.SymbolFlags.Alias) record(checker.getAliasedSymbol(symbol), sf.fileName);
            }
            // `const { a } = await import('./x')` names a through the namespace's type.
            if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
                const key = node.propertyName ?? node.name;
                if (ts.isIdentifier(key)) record(checker.getTypeAtLocation(node.parent).getProperty(key.text), sf.fileName);
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }

    const values = ts.SymbolFlags.Function | ts.SymbolFlags.Variable | ts.SymbolFlags.Class | ts.SymbolFlags.Enum;
    const unused: string[] = [];
    for (const sf of sources) {
        if (isTest(sf.fileName) || sf.fileName.includes('.generated.')) continue;
        const module = checker.getSymbolAtLocation(sf);
        if (!module) continue;
        for (const exported of checker.getExportsOfModule(module)) {
            if (exported.escapedName === 'default') continue;
            const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
            if (!(symbol.flags & values) || symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) continue;
            const own = (symbol.declarations ?? []).filter((d) => d.getSourceFile() === sf);
            if (own.length === 0) continue; // a re-export (a barrel)
            const users = new Set<string>();
            for (const decl of symbol.declarations ?? []) for (const f of usedIn.get(decl) ?? []) users.add(f);
            users.delete(sf.fileName);
            if (users.size === 0) unused.push(`${path.relative(root, sf.fileName)}: ${String(exported.escapedName)}`);
        }
    }
    return unused.sort();
};

describe('exports', () => {
    it('are exported only when another file uses them', () => {
        const unused = findUnusedExports();
        const isDoor = (entry: string) => Object.keys(PACKAGE_DOORS).some((door) => entry.endsWith(`/node_modules/${door}`));
        expect(unused.filter((entry) => !isDoor(entry))).toEqual([]);
        // A door that is used now, or gone from the package, is taken out of the list.
        expect(Object.keys(PACKAGE_DOORS).filter((door) => !unused.some((entry) => entry.endsWith(`/node_modules/${door}`)))).toEqual([]);
    }, 180_000);
});
