import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import ts from 'typescript';

const baseline = new URL('./typescript-baseline.json', import.meta.url);
const config = ts.getParsedCommandLineOfConfigFile(
  'tsconfig.json',
  { noEmit: true },
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      throw new Error(
        ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
      );
    },
  },
);
const host = {
  getCanonicalFileName: (name) => name,
  getCurrentDirectory: ts.sys.getCurrentDirectory,
  getNewLine: () => '\n',
};
if (config.errors.length) {
  throw new Error(ts.formatDiagnostics(config.errors, host));
}

const program = ts.createProgram(config.fileNames, config.options);
const diagnostics = ts.getPreEmitDiagnostics(program);
const modules = realpathSync('node_modules');
const messages = diagnostics.map((diagnostic) =>
  ts
    .formatDiagnostic(diagnostic, host)
    .replaceAll(modules, '<root>/node_modules')
    .replaceAll(process.cwd(), '<root>')
    .replaceAll('\r\n', '\n')
    .trimEnd(),
);
const snapshot = messages.length ? `${messages.join('\n\n')}\n` : '';
process.stdout.write(snapshot);

if (process.argv[2] === '--write') {
  writeFileSync(baseline, `${JSON.stringify(messages, null, 2)}\n`);
} else {
  // Consume one match at a time so duplicate diagnostics count individually.
  const remaining = JSON.parse(readFileSync(baseline, 'utf8'));
  const added = messages.filter((message) => {
    const index = remaining.indexOf(message);
    if (index === -1) return true;
    remaining.splice(index, 1);
    return false;
  });
  console.log(
    `TypeScript: ${messages.length} diagnostics, ${added.length} new, ${remaining.length} removed.`,
  );
  if (added.length || remaining.length) {
    if (added.length)
      console.error(`New or changed diagnostics:\n${added.join('\n')}`);
    console.error(
      'After reviewing fixes or line moves, run npm run typecheck:baseline -- --write and inspect the diff.',
    );
    process.exitCode = 1;
  }
}
