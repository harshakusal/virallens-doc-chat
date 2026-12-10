// Writes sample documents to ../../samples for manual testing and the demo.
import fs from 'node:fs';
import { makeDocx, makePolicyPdf } from '../test/fixtures.ts';
fs.mkdirSync('../../samples/v2', { recursive: true });
fs.writeFileSync('../../samples/membership-policy.pdf', await makePolicyPdf({ withInjection: true }));
fs.writeFileSync('../../samples/v2/membership-policy.pdf', await makePolicyPdf({ annualFee: '1,450' }));
fs.writeFileSync('../../samples/travel-policy.docx', await makeDocx());
console.log('samples written');
