import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const origin = 'http://127.0.0.1:4175';
const browser = await chromium.launch({headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe'});
let groups = [{id:7,name:'Old team',members:[12]}, {id:8,name:'Other team',members:[]}];
let writes = 0;
try {
 const page = await browser.newPage();
 await page.route('**/api/**', async route => {
   const path = new URL(route.request().url()).pathname;
   const headers = {'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true'};
   if (path.endsWith('/auth/session/')) return route.fulfill({headers,json:{authenticated:true,user:{id:1,username:'qa',email:'qa@example.test',name:'QA',role:'manager',is_staff:true}}});
   if (path.endsWith('/group/') && route.request().method() === 'GET') return route.fulfill({headers,json:groups});
   if (path.includes('/group/') && route.request().method() === 'PATCH') { writes++; const body = route.request().postDataJSON(); assert.deepEqual(body.expected, {name:'Old team', members:[12,13]}); groups = [{id:7,name:'Old team',members:[12,13,14]}, {id:8,name:'Other team',members:[]}]; return route.fulfill({status:409,headers,json:{detail:'Group changed'}}); }
   if (path.endsWith('/user/')) return route.fulfill({headers,json:[{user_id:12,username:'one',display_name:'Volunteer A'}, {user_id:13,username:'two',display_name:'Volunteer B'}]});
   return route.fulfill({status:404,headers,json:{}});
 });
 await page.goto(`${origin}/ptt`);
 await page.getByLabel('שם הקבוצה').waitFor();
 assert.equal(await page.getByLabel('שם הקבוצה').inputValue(),'Old team');
 groups = [{id:7,name:'Old team',members:[12,13]}, {id:8,name:'Other team',members:[]}];
 await page.getByRole('button',{name:'רענון'}).click();
 await page.getByText('הקבוצה השתנתה מאז פתיחת העריכה.',{exact:false}).waitFor();
 assert.equal(await page.getByRole('button',{name:'שמור חברים ושם'}).isDisabled(),true);
 await page.getByRole('button',{name:'טען נתונים מעודכנים'}).click();
 assert.equal(await page.getByRole('checkbox',{name:'Volunteer B'}).isChecked(),true);
 await page.getByLabel('שם הקבוצה').fill('Draft name');
 await page.getByRole('button',{name:'שמור חברים ושם'}).click();
 await page.getByText('הקבוצה השתנתה מאז פתיחת העריכה.',{exact:false}).waitFor();
 assert.equal(await page.getByLabel('שם הקבוצה').inputValue(),'Draft name');
 assert.equal(await page.getByRole('button',{name:'שמור חברים ושם'}).isDisabled(),true);
 groups = [{id:8,name:'Other team',members:[]}];
 await page.getByRole('button',{name:'רענון'}).click();
 await page.getByText('הקבוצה שנבחרה אינה זמינה. בחרו קבוצה מהרשימה.').waitFor();
 assert.equal(await page.getByRole('button',{name:'שמור חברים ושם'}).count(),0);
 assert.equal(writes,1);
 await page.getByRole('button',{name:/Other team/}).click();
 await page.waitForFunction(() => document.querySelector('input[aria-label="שם הקבוצה"]')?.value === 'Other team');
 console.log('PASS: changed memberships block stale save; server conflict preserves draft; deleted selection cannot overwrite another group.');
} finally { await browser.close(); }
