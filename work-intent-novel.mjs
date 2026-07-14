import { detectDeterministicIntent } from './lib/matrix-engine.js';
process.env.DB_TYPE='mysql';
console.log(JSON.stringify(detectDeterministicIntent('帮我生成金融事业部所有客户近三个月的含税收入趋势变化图，然后表的横轴是2026年1-3个月份，竖轴是不同的客户名称，内容是含税收入，这样展现'), null, 2));
