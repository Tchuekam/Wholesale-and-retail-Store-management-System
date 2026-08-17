const fs = require('fs');
const path = require('path');

const pngPath = path.resolve(__dirname, '../frontend/public/favicon.png');
const svgPath = path.resolve(__dirname, '../frontend/public/favicon.svg');

const b64 = fs.readFileSync(pngPath).toString('base64');
const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <image width="64" height="64" href="data:image/png;base64,${b64}"/>
</svg>`;

fs.writeFileSync(svgPath, svgContent);
console.log('favicon.svg created successfully!');
