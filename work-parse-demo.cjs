const fs = require('fs');
const src = fs.readFileSync('demo.html','utf8');
new Function(src.match(/<script>([\s\S]*)<\/script>/)[1]);
console.log('demo script ok');
