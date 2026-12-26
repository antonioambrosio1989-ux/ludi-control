import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildScheduleBoard,BOARD_BYE_ID as bye} from '../src/services/calendar/LudiScheduleBoardStatus.ts';
const f=(id,homeTeamId,awayTeamId,status,matchweek=1,extra={})=>({id,homeTeamId,awayTeamId,status,matchweek,...extra});
const cell=(board,lower=false,double=true)=>board.cell(lower?1:0,lower?0:1,lower?'b':'a',lower?'a':'b',double);
test('tutti gli stati della gara, senza modificare i dati',()=>{
 for(const [status,mark] of [['played','played'],['finished','played'],['scheduled','scheduled'],['live','scheduled'],['postponed','postponed'],['walkover','walkover']]){
  const fixtures=[Object.freeze(f('1','a','b',status))];Object.freeze(fixtures);
  assert.equal(cell(buildScheduleBoard(fixtures,['a','b'])).mark,mark);
 }
});
test('andata e ritorno non si scambiano dopo riformulazione',()=>{
 const board=buildScheduleBoard([f('b','b','a','scheduled',8),f('a','a','b','postponed',1,{calendarMatchweek:13})],['a','b']);
 assert.equal(cell(board).mark,'postponed');assert.equal(cell(board,true).mark,'scheduled');
 assert.equal(cell(board,true,false),undefined);assert.equal(board.cell(0,0,'a','a',true),undefined);
});
test('una sola gara occupa soltanto la prima metà',()=>{
 const board=buildScheduleBoard([f('a','b','a','played')],['a','b']);
 assert.equal(cell(board).mark,'played');assert.equal(cell(board,true),undefined);
});
test('annullate, squadre ritirate, playoff e doppioni non alterano la matrice',()=>{
 const board=buildScheduleBoard([f('1','a','b','cancelled'),f('2','a','b','played',1,{matchType:'titlePlayoff'}),f('3','a','withdrawn','played')],['a','b']);
 assert.equal(cell(board),undefined);
 const a=f('x','a','b','played');
 assert.equal(cell(buildScheduleBoard([a,a],['a','b']),true),undefined);
});
test('riposo grigio solo a giornata interamente conclusa',()=>{
 const teams=['a','b','c',bye], rest=f('bye','c',bye,'cancelled');
 const mark=(games)=>buildScheduleBoard([rest,...games],teams).cell(2,3,'c',bye,false).mark;
 assert.equal(mark([f('1','a','b','played')]),'byeCompleted');
 assert.equal(mark([f('1','a','b','walkover')]),'byeCompleted');
 assert.equal(mark([f('1','a','b','postponed')]),'scheduled');
 assert.equal(mark([f('1','a','b','scheduled')]),'scheduled');
 assert.equal(mark([]),'scheduled');
 assert.equal(mark([f('1','a','b','played'),f('2','a','c','played')]),'scheduled');
});
test('riposo escluso con squadre pari e inversione supportata',()=>{
 assert.equal(buildScheduleBoard([f('1',bye,'a','cancelled')],['a','b']).cell(0,1,'a',bye,false),undefined);
 const board=buildScheduleBoard([f('1',bye,'c','cancelled'),f('2','a','b','finished')],['a','b','c',bye]);
 assert.equal(board.cell(2,3,'c',bye,false).mark,'byeCompleted');
});
