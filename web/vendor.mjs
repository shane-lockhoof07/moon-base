// Copy the parts of Three.js the board uses from node_modules into vendor/,
// so the page loads nothing from a CDN.   npm ci && node vendor.mjs
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const src = 'node_modules/three';
rmSync('vendor', { recursive: true, force: true });
mkdirSync('vendor/three/addons/controls', { recursive: true });
cpSync(`${src}/build/three.module.min.js`, 'vendor/three/three.module.js');
cpSync(`${src}/examples/jsm/controls/OrbitControls.js`, 'vendor/three/addons/controls/OrbitControls.js');
cpSync(`${src}/LICENSE`, 'vendor/three/LICENSE');
console.log('vendored three into vendor/three');
