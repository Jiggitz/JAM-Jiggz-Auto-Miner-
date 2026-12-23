'use strict';
// Code signing hook for electron-builder (Azure Artifact Signing, through signtool).
// electron-builder calls this for JAM.exe, the uninstaller and the installer, in
// the right order. It only runs when JAM_SIGN=1, which build-signed.bat sets on a
// PC that is logged in to Azure (az login). Without it the build is left unsigned.
// WildRig is never bundled, so it is never signed or altered here.
const { execFileSync } = require('child_process');
const fs = require('fs');

exports.default = async function sign(configuration) {
  if (process.env.JAM_SIGN !== '1') return;
  const need = (name) => {
    const v = process.env[name];
    if (!v || !fs.existsSync(v)) throw new Error(`Signing: ${name} is not set or the file is missing (${v || 'empty'}). See signing/README.md.`);
    return v;
  };
  const signtool = need('JAM_SIGNTOOL');
  const dlib = need('JAM_SIGN_DLIB');
  const metadata = need('JAM_SIGN_METADATA');
  const file = configuration.path;
  console.log(`  • signing ${file}`);
  execFileSync(signtool, ['sign', '/v', '/fd', 'SHA256', '/tr', 'http://timestamp.acs.microsoft.com', '/td', 'SHA256', '/dlib', dlib, '/dmdf', metadata, file], { stdio: 'inherit' });
  execFileSync(signtool, ['verify', '/pa', '/v', file], { stdio: 'inherit' });
};
