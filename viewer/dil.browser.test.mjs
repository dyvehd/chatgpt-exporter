import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, before, after } from 'node:test';
import { chromium } from 'playwright-core';
import { unzipSync } from 'fflate';
import { createStore } from '../server/store.mjs';
import { createManager } from '../server/http.mjs';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';

const controls = `
  GenUI.copy('unsolicited'); GenUI.openUrl('https://example.invalid/');
  DIL.render(__dil.jsx(() => {
    const [n, set] = DIL.useState(0, {key:'count'});
    const [extra, add] = DIL.useState(0);
    return __dil.jsx('box', {gap:2},
      __dil.jsx('text',{size:'md'},'Forecast'),
      __dil.jsx('table',null,__dil.jsx('table-row',null,__dil.jsx('table-cell',null,'Table body'))),
      __dil.jsx('button',{onClick:()=>{set(n+1);add(extra+1)}},'Count '+n+'/'+extra),
      __dil.jsx('pressable',{disabled:true,onClick:()=>set(99)},'Disabled'),
      __dil.jsx(Link,{__resolutionId:n===4?'one':'two'}),
      __dil.jsx('button',{onClick:()=>GenUI.copy('Approved text')},'Request copy'),
      __dil.jsx('button',{onClick:()=>GenUI.openUrl(DIL.useConstants().report)},'Request link'),
      __dil.jsx('image',{src:'https://images.openai.com/blocked.png',alt:'Offline'}),
      __dil.jsx('chart',{data:[{label:'views',value:20000}]})
    );
  }));`;
const scenarios = {
  contents:`DIL.render(__dil.jsx(()=>{
    const [next,set]=DIL.useState(false);
    return __dil.jsx(__dil.Fragment,null,
      __dil.jsx('title',{size:'xl'},'Chapter'),
      __dil.jsx('card',null,__dil.jsx('title',{size:'md'},'Card metric')),
      __dil.jsx('button',{onClick:()=>set(true)},'Change section'),
      __dil.jsx('title',{size:'lg'},next?'Updated':'Overview'));
  }));`,
  columns:`DIL.render(__dil.jsx('table',null, ...[
    ['No.', 'Approach', 'Description'],
    ['1', 'New product', 'A product based on an invention that has never been available before.'],
    ['10', 'New market', 'An existing product for a new audience.']
  ].map((row,i)=>__dil.jsx('table-row',null,...row.map(value=>
    __dil.jsx('table-cell',{header:i===0},__dil.jsx('text',null,value)))))));`,
  visuals:`DIL.render(__dil.jsx('box',null,
    __dil.jsx('row',null,__dil.jsx(AsyncImage,{__resolutionId:'tea'}),__dil.jsx('text',null,'Tea')),
    __dil.jsx('box',{align:'center'},__dil.jsx('icon',{name:'wallet',size:'2xl'}),__dil.jsx('title',{size:'2xl'},'Budget')),
    ...['air-vent','laptop','fan'].map(name=>__dil.jsx('icon',{name,size:'3xl'})),
    ...['crown','swords','footprints','target'].map(name=>__dil.jsx('box',{padding:3},
      __dil.jsx('icon',{name,size:'2xl',color:'secondary'}),__dil.jsx('text',null,name))),
    __dil.jsx('icon',{name:'alert-circle',color:'warning'}),
    ...[100,65,30,100,90].map((w,i)=>__dil.jsx('box',{height:i<3?'10px':'28px',background:'surface-tertiary'},
      __dil.jsx('box',{width:w+'%',height:i<3?'10px':'28px',background:i===3?'#D59B54':'#648BC6'}))),
    __dil.jsx('row',null,...['#D59B54','#648BC6'].map(background=>__dil.jsx('box',{size:'10px',radius:'full',background}))),
    __dil.jsx('box',{background:'url(https://example.invalid/blocked.png)'})
  ));`,
  controls, empty:'DIL.render(null);', big:`DIL.render('x'.repeat(1100000));`,
  burst:`DIL.render(__dil.jsx(()=>{const [n,set]=DIL.useState(0);DIL.useEffect(()=>{if(n<500)set(n+1)},[n]);return String(n)}));`,
  stalled:`DIL.render('Initial content'); DIL.useEffect(()=>self.close(),[]);`,
  network:`DIL.render(__dil.jsx(()=>{const [s,set]=DIL.useState('Checking');
    DIL.useEffect(()=>{fetch('https://example.invalid/check').then(()=>set('Connected'),()=>set('Blocked'))},[]);
    return s+' '+self.origin+' '+typeof document;
  }));`,
  tall:`DIL.render(Array.from({length:80},(_,i)=>__dil.jsx('text',null,'Paragraph '+i)));`,
  long:`DIL.render(__dil.jsx(()=>{const [n,set]=DIL.useState(0);return __dil.jsx('button',{onClick:()=>set(n+1)},'Value '+n)}));`
};
const link = title=>({componentName:'Link',status:'resolved',state:{title,url:`https://example.invalid/${title}`}});
const metadata = code=>({view_state:{root:{count:4}},model_dil_v2:{code,constants:{report},fallbackMarkdown:'Readable forecast',
  appData:{opGenui:{componentResults:{one:link('First'),two:link('Second')}}}}});
const store=createStore(':memory:');
const server=createManager(store,'local-test');
let browser, report, path;
before(async()=>{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  // A real, different origin on loopback so the approved popup needs no Internet.
  report=`http://localhost:${server.address().port}/?report=approved`;
  const items=Object.keys(scenarios).map(id=>({id,title:id}));
  const plan=store.catalog({identity:{account:'local',workspace:'demo'},items});
  for (const {id} of items) {
    const mapping={};
    let last=null;
    function append(key,role,text,meta={}) {
      mapping[key]={id:key,parent:last,children:[],message:{id:key,author:{role},metadata:meta,content:{content_type:'text',parts:[text]}}};
      if (last) mapping[last].children.push(key);
      last=key;
    }
    for(let i=0;i<(id==='long'?18:1);i++) {
      append('q'+i,'user','Prompt '+i);
      const meta=metadata(scenarios[id]);
      if (id==='contents') meta.model_dil_v2.fallbackMarkdown='## Fallback heading';
      if (id==='visuals') meta.model_dil_v2.appData.opGenui.componentResults.tea={
        componentName:'AsyncImage',status:'resolved',state:{frame_max_width:'112px',frame_aspect_ratio:'3:4',
          image_fit:'contain',images:[{content_url:'https://images.openai.com/static-rsc-4/tea',alt:'Tea bottle'}]}};
      append('a'+i,'assistant','{@body originalProgram}',meta);
    }
    if (id==='contents') {
      append('q1','user','# Not an answer');
      const body='Paragraph.\n\n'.repeat(24);
      append('a1','assistant',`# Guide\n\n## **Repeated**\n\n${body}### Discussion\n\nQuestion?\n\n## Next\n\n### Approach\n\nIntro.\n\n## Repeated\n\n${body}### Last\n\nEnd.`);
    }
    if (id==='controls') {
      for (let i=1;i<=4;i++) {
        last='a0';
        append('alt'+i,'user','Long branch prompt for checking space between the tree and the selection checkbox '+i);
        append('reply'+i,'assistant','Alternate reply');
      }
      last='a0';
    }
    store.saveGraph({...plan,graph:{id,title:id,mapping,current_node:last}});
  }
  const [id]=store.pendingImages(plan);
  const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  await store.cacheImage({...plan,id},async()=>new Response(pixel));
  path=base+'/view/'+plan.scope+'/';
  browser=await chromium.launch(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{channel:'chrome'});
});
after(async()=>{await browser?.close();server.close();store.close();});

async function open(t, url, height=900) {
  const page=await browser.newPage({viewport:{width:1250,height},locale:'en-US'});
  t.after(()=>page.close());
  page.setDefaultTimeout(6000);
  const requests=[];
  await page.context().route('https://**',route=>{
    requests.push(route.request().url());
    return route.fulfill({contentType:'text/html',body:'external',headers:{'Access-Control-Allow-Origin':'*'}});
  });
  await page.goto(url);
  return {page,requests};
}
const button=(page,name)=>page.getByRole('button',{name,exact:true});

test('opaque worker cannot reach network or DOM; the reader disallows dynamic evaluation',async t=>{
  const {page,requests}=await open(t,path+'network');
  await page.getByText('Blocked null undefined',{exact:true}).waitFor();
  assert.deepEqual(requests,[]);
  assert.equal(await page.locator('iframe').evaluate(frame=>frame.contentDocument),null);
  // Ordinary DevTools evaluation bypasses the page's eval restriction.
  const session=await page.context().newCDPSession(page);
  const {exceptionDetails}=await session.send('Runtime.evaluate',{
    expression:`new Function('return 1')`,allowUnsafeEvalBlockedByCSP:false
  });
  assert.equal(exceptionDetails?.exception?.className,'EvalError');
});

test('host actions need approval, disabled pressables cannot fire and changed links resolve again',async t=>{
  const {page,requests}=await open(t,path+'controls');
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await button(page,'Count 4/0').waitFor();
  assert.equal(await page.locator('#artifact-action').isVisible(),false);
  assert.deepEqual(requests,[]);
  assert.equal(await page.locator('.dil-link').getAttribute('href'),'https://example.invalid/First');
  assert.match(await page.locator('.dil-chart').textContent(),/20K/);
  // aria-disabled alone stops Playwright's actionability check, not pointer events.
  await page.locator('.dil-pressable').click({force:true});
  await page.locator('.dil-pressable').press('Enter');
  await button(page,'Count 4/0').click();
  await button(page,'Count 5/1').waitFor();
  assert.equal(await page.locator('.dil-link').getAttribute('href'),'https://example.invalid/Second');
  await button(page,'Request copy').click();
  await page.locator('#artifact-action[open]').waitFor();
  assert.equal(await page.locator('#action-value').textContent(),'Approved text');
  await button(page,'Cancel').click();
  const clipboard=()=>page.evaluate(()=>navigator.clipboard.readText());
  assert.notEqual(await clipboard(),'Approved text');
  await button(page,'Request copy').click();
  await page.locator('#approve').click();
  await page.getByText('Copied',{exact:true}).waitFor();
  assert.equal(await clipboard(),'Approved text');
  await button(page,'Request link').click();
  await page.locator('#artifact-action[open]').waitFor();
  assert.equal(page.context().pages().length,1);
  assert.equal(await page.locator('#action-value').textContent(),report);
  const popup=page.context().waitForEvent('page');
  await page.locator('#approve').click();
  const opened=await popup;
  assert.equal(opened.url(),report);
  await opened.locator('#scope').waitFor();
  assert.equal(await opened.evaluate(()=>window.opener),null);
});

test('a failed tokenizer download does not block the hosted turn or its preview',async t=>{
  const {page}=await open(t,'about:blank');
  await page.context().route('**/tokenizer.js',route=>route.abort());
  const response=await page.goto(path+'controls');
  assert.equal(response.headers()['content-encoding'],'gzip');
  await page.getByText('Token count unavailable',{exact:true}).waitFor();
  await button(page,'Count 4/0').click();
  await button(page,'Count 5/1').waitFor();
  assert.equal(await page.locator('#tree-title').textContent(),'controls');
});

test('source, fallback, readable search, clipboard, Markdown and lifecycle restoration agree',async t=>{
  const {page}=await open(t,path+'controls');
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  const answer=page.locator('[data-message-id="a0"]');
  await button(page,'Count 4/0').click();
  await button(page,'Count 5/1').waitFor();
  await button(answer,'Source').click();
  assert.equal(await page.locator('iframe').count(),0);
  assert.equal(await answer.locator('.source').textContent(),'{@body originalProgram}');
  await button(answer,'Copy source').click();
  await page.waitForFunction(async()=>await navigator.clipboard.readText()==='{@body originalProgram}');
  await button(answer,'Rendered').click();
  await page.waitForSelector('iframe',{state:'attached'});
  await button(page,'Count 5/1').click();
  await button(page,'Count 6/2').waitFor();
  await button(page,'Preview').click();
  assert.equal(await page.locator('iframe').count(),0);
  assert.equal(await answer.locator('.prose').innerText(),'Readable forecast');
  await button(answer,'Copy message').click();
  await page.waitForFunction(async()=>await navigator.clipboard.readText()==='Readable forecast');
  await button(page,'Preview').click();
  await page.waitForSelector('iframe',{state:'attached'});
  // Exercise the persisted-page event path even where automation disables BFCache.
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  assert.equal(await page.locator('iframe').count(),0);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await page.waitForSelector('iframe',{state:'attached'});
  await button(page,'Count 6/2').click();
  await button(page,'Count 7/3').waitFor();
  await page.fill('#search','forecast');
  await page.locator('.result').click();
  await answer.locator('.prose mark').waitFor();
  await page.fill('#search','originalProgram');
  assert.equal(await page.locator('.result').count(),0);
  await page.click('#export');
  const readable=await page.inputValue('#source');
  assert.match(readable,/Readable forecast/);
  assert.doesNotMatch(readable,/originalProgram/);
  await page.waitForFunction(count=>document.getElementById('export-count').textContent===count+' tokens',countTokens(readable));
  await page.locator('#output summary').click();
  await page.check('[name=original]');
  const original=await page.inputValue('#source');
  assert.match(original,/\{@body originalProgram\}/);
  await page.waitForFunction(count=>document.getElementById('export-count').textContent===count+' tokens',countTokens(original));
});

test('contents marker spans the continuing section and all headings in view across levels',async t=>{
  const {page}=await open(t,path+'contents',720);
  await button(page,'Full path').click();
  await button(page,'Show table of contents').click();
  const nav=page.locator('#contents-list');
  const highlighted=nav.locator('.contents-link.in-view:visible');
  const check=async labels=>{
    await highlighted.nth(labels.length-1).waitFor();
    assert.deepEqual(await highlighted.allTextContents(),labels);
    const {top,bottom,first,last}=await highlighted.evaluateAll(links=>{
      const list=document.getElementById('contents-list');
      const marker=getComputedStyle(list,'::before');
      const top=list.getBoundingClientRect().top-list.scrollTop+parseFloat(marker.top);
      return {top,bottom:top+parseFloat(marker.height),first:links[0].getBoundingClientRect().top,
        last:links.at(-1).getBoundingClientRect().bottom};
    });
    assert.ok(Math.abs(top-first)<=1 && Math.abs(bottom-last)<=1);
  };
  await button(nav,'Discussion').waitFor();
  await page.locator('.prose h3').first().evaluate(el=>el.scrollIntoView({block:'center'}));
  await check(['Repeated','Discussion','Next','Approach','Repeated']);
  await button(nav,'Collapse Next').click();
  await check(['Repeated','Discussion','Next','Repeated']);
  await button(nav,'Expand Next').click();
  await button(nav,'Repeated').nth(1).click();
  await button(nav,'Discussion').and(highlighted).waitFor({state:'hidden'});
  await check(['Repeated']);
  await page.locator('#detail-scroll').evaluate(el=>el.scrollTop=el.scrollHeight);
  await check(['Repeated','Last']);
});

test('contents follows rendered assistant headings across preview updates, fallback and full path',async t=>{
  const {page}=await open(t,path+'contents');
  await button(page,'Show table of contents').click();
  const nav=page.getByRole('navigation',{name:'Table of contents'});
  await button(nav,'Overview').waitFor();
  assert.deepEqual(await nav.locator('.contents-link').allTextContents(),['Chapter','Overview']);
  await button(page,'Change section').click();
  await button(nav,'Updated').waitFor();
  await button(nav,'Collapse Chapter').click();
  assert.equal(await button(nav,'Updated').isVisible(),false);
  await button(nav,'Expand Chapter').click();
  await button(page,'Preview').click();
  await button(nav,'Fallback heading').waitFor();
  assert.equal(await button(nav,'Chapter').count(),0);
  await button(page,'Full path').click();
  await button(nav,'Turn 2').waitFor();
  await button(nav,'Chapter').waitFor();
  assert.equal(await button(nav,'Not an answer').count(),0);
  await button(nav,'Repeated').nth(1).click();
  const position=()=>page.evaluate(()=>document.querySelector('[data-message-id="a1"] h2:last-of-type').getBoundingClientRect().top-
    document.getElementById('detail-scroll').getBoundingClientRect().top);
  assert.ok(Math.abs(await position()-16)<2);
  assert.equal(await button(nav,'Repeated').nth(1).getAttribute('aria-current'),'location');
  await page.locator('#detail-scroll').evaluate(el=>el.scrollTop=el.scrollHeight);
  await nav.locator('[aria-current]').filter({hasText:'Last'}).waitFor();
  await page.reload();
  await button(nav,'Last').waitFor();
  await button(page,'Close table of contents').click();
  assert.equal(await nav.isVisible(),false);
});

test('narrow contents floats over the reader and closes after jumping',async t=>{
  const {page}=await open(t,path+'contents');
  await page.setViewportSize({width:390,height:780});
  await button(page,'Full path').click();
  await button(page,'Show table of contents').click();
  await button(page,'Last').click();
  assert.equal(await page.locator('#contents').isVisible(),false);
  assert.equal(await page.locator('#detail-scroll').evaluate(el=>el.offsetWidth),390);
  const heading=page.getByRole('heading',{name:'Last',exact:true});
  await heading.waitFor();
  assert.ok(await heading.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
});

test('branch lanes clear labels, the toolbar fits and the tree can collapse without losing its width',async t=>{
  const {page}=await open(t,path+'controls');
  await page.locator('.turn-row').first().waitFor();
  await page.locator('#split').press('ArrowLeft');
  const width=await page.locator('aside').evaluate(el=>el.offsetWidth);
  for (const w of [1568,1120,390]) {
    await page.setViewportSize({width:w,height:780});
    const layout=await page.evaluate(()=>{
      const rect=selector=>document.querySelector(selector).getBoundingClientRect();
      const gutter=rect('.graph-lines').right;
      return {
        overflow:document.body.scrollWidth>innerWidth,
        aligned:rect('#branch').bottom<=rect('#settings').bottom+4,
        clear:[...document.querySelectorAll('.turn-list li')].every(row=>{
          const check=row.querySelector('input').getBoundingClientRect();
          return [...row.querySelectorAll('.prompt,.turn-meta')].every(label=>{
            const box=label.getBoundingClientRect();
            return box.left>=gutter && box.right<check.left;
          });
        })
      };
    });
    assert.equal(layout.overflow,false);
    assert.equal(layout.clear,true);
    if(w>940) assert.equal(layout.aligned,true);
    await button(page,'Hide tree').click();
    assert.equal(await page.locator('#split').isVisible(),false);
    assert.equal(await page.locator('aside').isVisible(),false);
    assert.equal(await page.locator('main').evaluate(el=>el.offsetWidth),w);
    await button(page,'Show tree').click();
  }
  await page.setViewportSize({width:1250,height:900});
  await button(page,'Hide tree').click();
  await page.reload();
  await button(page,'Show tree').waitFor();
  await page.keyboard.press('/');
  assert.equal(await page.locator('aside').evaluate(el=>el.offsetWidth),width);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'search');
});

test('artifact table columns share widths based on content, not equal fractions',async t=>{
  const {page}=await open(t,path+'columns');
  const table=page.getByRole('table');
  await table.getByRole('columnheader',{name:'Description'}).waitFor();
  for (const width of [1250,390]) {
    await page.setViewportSize({width,height:900});
    const [header,...body]=await table.getByRole('row').evaluateAll(rows=>
      rows.map(row=>Array.from(row.children,cell=>cell.getBoundingClientRect().width)));
    for (const row of body) assert.deepEqual(row,header);
    const [number,approach,description]=header;
    assert.ok(number<approach && approach<description);
    assert.ok(number<(number+approach+description)*.15);
    assert.ok(await table.evaluate(el=>el.clientWidth<=el.parentElement.clientWidth));
  }
});

test('Reading settings resize artifact prose and tables without resetting interactive state',async t=>{
  const {page}=await open(t,path+'controls');
  await button(page,'Count 4/0').click();
  await button(page,'Count 5/1').waitFor();
  const fonts=()=>page.evaluate(()=>['.prose','.dil-text','.dil-table-cell'].map(selector=>{
    const style=getComputedStyle(document.querySelector(selector));
    return [style.fontSize,style.fontFamily];
  }));
  const initial=await fonts();
  assert.deepEqual(initial,[initial[0],initial[0],initial[0]]);
  await page.click('#settings');
  await page.selectOption('[name=size]','24');
  await page.selectOption('[name=font]','monospace');
  await button(page,'Done').click();
  assert.deepEqual(await fonts(),Array(3).fill(['24px','monospace']));
  await button(page,'Count 5/1').waitFor();
});

test('artifact text fills the reading width across presets, custom units and reloads',async t=>{
  const {page}=await open(t,path+'controls');
  await button(page,'Hide tree').click();
  await button(page,'Count 4/0').click();
  await button(page,'Count 5/1').waitFor();
  const measure=async()=> {
    const {text,stage,available,transcript}=await page.evaluate(()=>{
      const stage=document.querySelector('.artifact-stage');
      const css=getComputedStyle(stage);
      return {
        text:document.querySelector('.dil-text').clientWidth,
        stage:stage.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight),
        available:document.querySelector('#detail-scroll').clientWidth,
        transcript:document.querySelector('#transcript').clientWidth
      };
    });
    assert.equal(text,stage);
    return {transcript,available};
  };
  await page.click('#settings');
  const choose=value=>page.selectOption('[name=width]',value);
  await choose('54ch');
  const compact=await measure();
  await choose('76ch');
  const standard=await measure();
  await choose('100ch');
  const wide=await measure();
  assert.ok(compact.transcript<standard.transcript && standard.transcript<wide.transcript);
  await choose('none');
  const full=await measure();
  assert.equal(full.transcript,full.available);
  assert.ok(full.transcript>1100);
  await choose('custom');
  await page.fill('#width-value','76');
  assert.equal((await measure()).transcript,standard.transcript);
  await page.selectOption('[name=widthUnit]','%');
  await page.fill('#width-value','80');
  assert.equal((await measure()).transcript,Math.round(full.available*.8));
  await page.fill('#width-value','');
  await button(page,'Done').click();
  assert.equal(await page.locator('#reading').isVisible(),true);
  await page.selectOption('[name=widthUnit]','px');
  await page.fill('#width-value','1130');
  await button(page,'Done').click();
  assert.equal((await measure()).transcript,1130);
  await button(page,'Count 5/1').waitFor();
  await page.reload();
  await button(page,'Count 4/0').waitFor();
  assert.equal((await measure()).transcript,1130);
  await page.setViewportSize({width:650,height:900});
  const narrow=await measure();
  assert.equal(narrow.transcript,narrow.available);
});

test('scrolling over a tall artifact moves the transcript on desktop and mobile',async t=>{
  const {page}=await open(t,path+'tall');
  const stage=page.locator('.artifact-stage');
  await page.getByText('Paragraph 79',{exact:true}).waitFor();
  for (const width of [1250,390]) {
    await page.setViewportSize({width,height:780});
    await stage.evaluate(el=>el.scrollIntoView({block:'start'}));
    assert.ok(await stage.evaluate(el=>el.clientHeight>=el.scrollHeight && el.clientHeight>innerHeight));
    const before=await page.locator('#detail-scroll').evaluate(el=>el.scrollTop);
    const box=await stage.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+60);
    await page.mouse.wheel(0,350);
    await page.waitForFunction(top=>document.querySelector('#detail-scroll').scrollTop>top,before);
    assert.equal(await stage.evaluate(el=>el.scrollTop),0);
  }
});

test('offline artifacts show cached images, aligned glyphs, proportional fills and legend dots',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'artifact-visuals-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const zip=unzipSync(new Uint8Array(await (await fetch(path.replace('/view/','/export/')+'visuals')).arrayBuffer()));
  assert.equal(Object.keys(zip).filter(k=>k.startsWith('attachments/image-')).length,1);
  const file=join(dir,'tree.html');
  writeFileSync(file,zip['tree.html']);
  const {page,requests}=await open(t,pathToFileURL(file).href,1800);
  const photo=page.getByAltText('Tea bottle');
  await photo.waitFor();
  await photo.evaluate(img=>img.decode());
  const rect=await photo.boundingBox();
  assert.equal(rect.width,112);
  assert.ok(Math.abs(rect.width/rect.height-.75)<.01);
  assert.equal(await photo.evaluate(img=>getComputedStyle(img).objectFit),'contain');
  const icons=await page.locator('.dil-icon svg').evaluateAll(nodes=>nodes.map(svg=>{
    const rect=svg.getBoundingClientRect(), label=svg.parentElement.nextElementSibling;
    return {shape:svg.innerHTML,width:rect.width,color:getComputedStyle(svg).color,
      left:rect.left, label:label?.getBoundingClientRect().left};
  }));
  assert.equal(new Set(icons.map(i=>i.shape)).size,9);
  assert.ok(icons.slice(1,4).every(i=>i.width>icons[0].width && icons[0].width>16));
  assert.ok(icons.slice(4,8).every(i=>i.left===i.label && i.color!==icons[8].color));
  assert.equal(await page.locator('.dil-title').evaluate(el=>parseFloat(getComputedStyle(el).fontSize)/parseFloat(getComputedStyle(el.parentNode).fontSize)),1.5);
  const bars=await page.locator('.dil-bg-surface-tertiary').evaluateAll(tracks=>tracks.map(track=>{
    const fill=track.firstElementChild;
    return [Math.round(fill.offsetWidth/track.offsetWidth*100),fill.offsetHeight,getComputedStyle(fill).backgroundColor,
      getComputedStyle(track).backgroundColor!=='rgba(0, 0, 0, 0)'];
  }));
  const blue='rgb(100, 139, 198)', gold='rgb(213, 155, 84)';
  assert.deepEqual(bars,[[100,10,blue,true],[65,10,blue,true],[30,10,blue,true],[100,28,gold,true],[90,28,blue,true]]);
  const dots=await page.locator('.dil-radius-full').evaluateAll(nodes=>nodes.map(n=>[n.offsetWidth,n.offsetHeight,getComputedStyle(n).backgroundColor]));
  assert.deepEqual(dots,[[10,10,gold],[10,10,blue]]);
  assert.deepEqual(requests,[]);
});

test('offline ZIP reader lazily caps workers and retains state across scrolling and redraw',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'artifact-zip-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const bytes=await (await fetch(path.replace('/view/','/export/')+'long')).arrayBuffer();
  const file=join(dir,'tree.html');
  writeFileSync(file,unzipSync(new Uint8Array(bytes))['tree.html']);
  const {page}=await open(t,pathToFileURL(file).href,2400);
  await page.click('#path-mode');
  await page.waitForFunction(()=>document.getElementById('total').textContent.endsWith(' tokens'));
  await page.waitForFunction(()=>document.querySelectorAll('[data-dil-ready]').length>3);
  assert.equal(await page.locator('iframe').count(),3);
  const first=page.locator('[data-message-id="a0"]'),last=page.locator('[data-message-id="a17"]');
  assert.equal(await last.locator('.dil-button').count(),0);
  await button(first,'Value 0').click();
  await button(first,'Value 1').waitFor();
  await last.scrollIntoViewIfNeeded();
  await button(last,'Value 0').waitFor();
  assert.ok(await page.locator('iframe').count()<=3);
  await first.scrollIntoViewIfNeeded();
  await button(first,'Value 1').click();
  await button(first,'Value 2').waitFor();
  await page.click('#turn-mode');
  await button(first,'Value 2').waitFor();
});

for (const [id,reason] of Object.entries({empty:/no content/,big:/too large/,burst:/output budget/,stalled:/stopped responding/})) {
  test(`${id} preview stops and falls back to readable text`,async t=>{
    const {page}=await open(t,path+id);
    const notice=page.locator('.artifact-notice');
    await notice.waitFor({timeout:8000});
    assert.match(await notice.textContent(),reason);
    assert.equal(await page.locator('iframe').count(),0);
    assert.equal(await page.locator('[data-role=assistant] .prose').innerText(),'Readable forecast');
  });
}
