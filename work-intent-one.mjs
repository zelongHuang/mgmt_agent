import { detectDeterministicIntent } from './lib/matrix-engine.js';
process.env.DB_TYPE='mysql';
console.log(JSON.stringify(detectDeterministicIntent('金融事业部近三个月毛利率趋势走向图'), null, 2));
