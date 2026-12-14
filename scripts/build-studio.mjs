import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
await build({
  absWorkingDir:fileURLToPath(new URL('../',import.meta.url)),
  entryPoints:['apps/workbench/src/main.tsx'], outfile:'apps/studio/workbench.js',
  bundle:true, format:'iife', globalName:'RoomWorkbench', jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"'}, minify:true, target:'es2022',
});
