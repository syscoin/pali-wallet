import assert from 'node:assert/strict';
import test from 'node:test';
import {screenFixture,screenElements} from './screenFixture.ts';

function fixture() {
 return screenFixture(new URL('../src/screens/GuardianPanel.tsx',import.meta.url),'GuardianPanel',{
   'react-native':{Platform:{OS:'ios'},View:'View',ActivityIndicator:'Spinner',StyleSheet:{create:(v:unknown)=>v}},
   '../ui':{Icon:'Icon',IconButton:'Back',Text:'Text',Card:'Card',Button:'Button',Notice:'Notice',styles:{},colors:{}},
   './IdleActivityBoundary':{IdlePressable:'Choice',IdleTextInput:'Field'},
   './GuardianQr':{GuardianQrInput:'Scan',GuardianQrDisplay:'QR'},
 });
}

test('Guardian keeps full terms visible and retires QR and account actions while busy',()=>{
 const screen = fixture();
 const address='0x'+'ab'.repeat(20);
 const seen:string[]=[];
 const view={
   title:'Guardian',back:()=>seen.push('back'),rows:[{label:'Address',value:address},{label:'Amount',value:'1.000000000000000001 SYS',emphasis:true}],
   fields:[{id:'password',label:'Password',secret:true,multiline:true,value:'',change:()=>{}}],
   actions:[{label:'Review',run:()=>seen.push('review')}], choices:[{label:'Companion',detail:address,selected:true,run:()=>seen.push('choose')}],scan:{},
 };
 const render=(busy:boolean)=> screenElements(screen.render({view:{...view,busy}}));
 try{
   const active=render(false);
   assert.deepEqual(active.filter(e=>e.props.selectable).map(e=>e.children[0]),view.rows.map(r=>r.value));
   const choice=active.find(e=>e.type==='Choice')!;
   assert.equal(choice.props.accessibilityState.selected,true);
   assert.equal(choice.props['aria-pressed'],true);
   const input=active.find(e=>e.type==='Field')!;
   assert.equal(input.props.secureTextEntry,true);
   assert.equal(input.props.multiline,false);
   assert.equal(active.some(e=>e.type==='Scan'),true);
   for(const e of active) if(e.props.onPress)e.props.onPress();
   assert.deepEqual(seen,['back','choose','review']);
   const pending=render(true);
   assert.ok(pending.every(e=>!e.props.onPress||e.props.disabled));
   assert.equal(pending.find(e=>e.type==='Field')!.props.editable,false);
   assert.equal(pending.some(e=>e.type==='Scan'),false);
 }finally{screen.close();}
});

test('Guardian menu rows are single named controls with supporting text and keep action order', () => {
  const screen = fixture();
  const seen: string[] = [];
  const actions = [
    { label: 'Send', style: 'primary' },
    { label: 'Approval device', detail: 'Pair another Pali account.', style: 'menu' },
    { label: 'Recovery', detail: 'Choose a guardian and a recovery window.', style: 'menu', disabled: true },
    { label: 'Freeze', style: 'danger' },
    { label: 'Recent transaction', style: 'menu' },
    { label: 'Exit Guardian', style: 'link' },
  ].map(item => ({ ...item, run: () => seen.push(item.label) }));
  const render = (busy: boolean) => screenElements(screen.render({ view: { title: 'Guardian', busy, actions } }));
  try {
    const active = render(false);
    assert.equal(active.filter(element => element.type === 'Card').length, 2);
    const controls = active.filter(el => el.props.onPress);
    assert.deepEqual(controls.map(el => el.props.title ?? el.props.accessibilityLabel), [
      'Send', 'Approval device. Pair another Pali account.', 'Recovery. Choose a guardian and a recovery window.',
      'Freeze', 'Recent transaction', 'Exit Guardian',
    ]);
    assert.equal(controls[5]?.props.variant, 'quiet');
    for (const row of controls.filter(el => el.type === 'Choice')) {
      assert.equal(row.props.accessibilityRole, 'button');
      assert.equal(row.props.accessibilityState.disabled, row.props.disabled);
      assert.equal(screenElements(row).filter(el => el.props.onPress).length, 1);
      assert.ok(screenElements(row).some(el => el.props.name === 'chevron-right'));
      assert.equal(screenElements(row).some(el => el.props.numberOfLines), false);
    }
    assert.ok(active.some(el => el.children.includes(actions[2]!.detail)));
    controls[1]!.props.onPress();
    assert.deepEqual(seen, ['Approval device']);
    assert.equal(controls[2]!.props.disabled, true);
    assert.ok(render(true).every(el => !el.props.onPress || el.props.disabled));
  } finally { screen.close(); }
});

test('only marked verification hashes collapse and each new review starts with the details closed', () => {
  const screen = fixture();
  const address = '0x' + 'ab'.repeat(20), hash = '0x' + 'ef'.repeat(32);
  const rows = [
    { label: 'Amount', value: '123456789.000000000000000001 zkSYS', emphasis: true },
    { label: 'Recipient', value: address, emphasis: true, technical: true },
    { label: 'Transaction digest', value: hash, technical: true },
    { label: 'Key loss', value: 'Losing both keys prevents recovery.', emphasis: true },
    { label: 'Maximum fee', value: '0.000000000000000012 SYS or zkSYS', emphasis: true, technical: true },
    { label: 'Key commitment', value: '0x' + 'bc'.repeat(32), emphasis: true },
  ];
  const render = (items = rows, rev = 5) => screenElements(screen.render({ view: { title: 'Review', actions: [], rows: items, rev } }));
  try {
    const active = render();
    const values = active.filter(el => el.props.selectable);
    assert.deepEqual(values.map(el => el.children[0]), rows.filter(r => r.value !== hash).map(r => r.value));
    assert.ok(values.every(el => !el.props.numberOfLines && !el.props.adjustsFontSizeToFit));
    const styles = values.map(el => Object.assign({}, ...[el.props.style].flat(3)));
    assert.equal(styles[0]!.fontVariant[0], 'tabular-nums');
    assert.equal(styles[1]!.fontFamily, 'Menlo');
    assert.equal(styles[2]!.fontVariant, undefined);
    assert.equal(styles[3]!.fontVariant[0], 'tabular-nums');
    assert.equal(styles[4]!.fontFamily, 'Menlo');
    const toggle = active.find(el => el.props.expanded === false)!;
    toggle.props.onPress();
    const expanded = render(rows.slice());
    assert.ok(expanded.some(el => el.props.selectable && el.children.includes(hash)));
    assert.ok(expanded.some(el => el.props.expanded === true));
    assert.ok(!render(rows, 6).some(el => el.children.includes(hash)));
  } finally { screen.close(); }
});
