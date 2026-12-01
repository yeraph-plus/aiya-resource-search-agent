import { readFile } from 'node:fs/promises';
import { openStore } from '../src/storage.ts';

// Container-side recovery for the single administrator: node scripts/admin-reset.ts --username NAME (--password-file PATH | --password-stdin)
// Never reads or prints the existing password; revokes every administrator session.
const args=process.argv.slice(2);
const value=(name: string) => {const i=args.indexOf(name);return i>=0?args[i+1]:undefined;};
const username=value('--username');
if (args.includes('--help')||!username) {
  console.error('usage: node scripts/admin-reset.ts --username NAME (--password-file PATH | --password-stdin)');
  process.exit(username?0:1);
}
async function password() {
  const file=value('--password-file');
  if (file) return (await readFile(file,'utf8')).trim();
  if (args.includes('--password-stdin')) {
    const chunks: Buffer[]=[];for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString('utf8').trim();
  }
  throw new Error('provide --password-file PATH or --password-stdin');
}
const store=await openStore();
try {await store.resetAdmin(username,await password());console.log(`administrator "${username}" reset; all sessions revoked`);}
finally {store.close();}
