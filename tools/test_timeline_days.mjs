import {loadMapperTestSource} from './mapper_test_source.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const {source: html} = await loadMapperTestSource();
function source(name){
  const start=html.search(new RegExp(`function ${name}\\(`));assert.ok(start>=0,name);
  let i=html.indexOf('{',start)+1,depth=1;
  for(;depth&&i<html.length;i++){if(html[i]==='{')depth++;else if(html[i]==='}')depth--;}
  return html.slice(start,i);
}
const context=vm.createContext({Date,Intl,Number,Math,String,currentSeriesHours:[],getStageValue:()=>1, getTimelineHourColor:e=>e.color,
  currentDataMode:'forecast', currentOverlayMode:'depth',isMobileTimeline:()=>false,currentHourIndex:0,
  timelineDayCache:null, revealTimelineDay(){},
  document:{getElementById:()=>({appendChild(){}}), createElement:()=>({
    classList:{toggle(){}},style:{setProperty(){}},dataset:{},setAttribute(k,v){this[k]=v;},addEventListener(){},
    append(...nodes){this.textContent=nodes.map(n=>n.textContent??n).join('');},
    replaceChildren(...nodes){this.append(...nodes);}
  })}});
const formatter=html.match(/const NY_PARTS_FORMATTER = new Intl.DateTimeFormat\("en-US", \{[\s\S]*?\n    \}\);/)[0];
vm.runInContext('const NEW_YORK_TIME_ZONE="America/New_York";\n'+formatter+'\n'+['getNyParts','getEntryESTDate','sameEntryESTDay','formatTimelineDayLabel','renderTimelineDays','buildTimelineGroupGradient'].map(source).join('\n'),context);
function displayedGroups(){
  context.renderTimelineDays();
  return context.timelineDayCache.groups.map(group=>({...group,hours:group.end-group.start+1}));
}
function series(start,hours){return Array.from({length:hours},(_,i)=>({timeUtc:new Date(Date.parse(start)+i*3600000).toISOString()}));}
for(const [start,hours,expected] of [
  ['2026-09-22T10:00:00Z',48,[18,24,6]],
  ['2026-11-01T04:00:00Z',49,[25,24]],
  ['2026-03-08T05:00:00Z',47,[23,24]]
]){
  context.currentSeriesHours=series(start,hours);
  const groups=displayedGroups();
  assert.deepEqual(Array.from(groups,g=>g.hours),expected,start);
  for(const {button} of groups) {assert.equal(button['aria-label'],button.textContent);assert.match(button.textContent,/^[A-Z][a-z]{2} [0-9]{1,2}$/);}
  assert.equal(groups[0].start,0);assert.equal(groups.at(-1).end,hours-1);
  for(let i=1;i<groups.length;i++)assert.equal(groups[i].start,groups[i-1].end+1);
}
context.currentSeriesHours=[];assert.equal(displayedGroups().length,0);
context.currentSeriesHours=[{color:'green'},{color:'orange'},{color:'red'}];
assert.equal(context.buildTimelineGroupGradient(0,2,true),'linear-gradient(90deg, green 0.000%, green 25.000%, orange 25.000%, orange 75.000%, red 75.000%, red 100.000%)');
console.log('New York partial-day/DST grouping and exact slider-thumb color alignment passed.');
