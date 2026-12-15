import test from 'node:test';
import assert from 'node:assert/strict';
import {detectCommentScenario, assertCommentStyle} from '../src/comment-style.mjs';

test('多场景精准识别：覆盖避雷吃瓜、反广、已有基础考级、留学、上班族、比价、零基础等', () => {
 // 线上翻车案例 1：避雷帖下超短问“哪家”
 const s1 = detectCommentScenario('哪家', '赶紧避雷韩语网课，口头承诺不写进合同真的坑');
 assert.equal(s1.scenario, 'short_bystander_avoid');
 assert.equal(s1.language, 'ko');
 assert.equal(s1.isShortBystander, true);

 // 线上翻车案例 2：明确“不要广”且已有四十音基础
 const s2 = detectCommentScenario('姐妹们求推荐啊[哭惹R] 不要广', '已经自学完四十音 想系统学习韩语 考topik 各种水军避雷贴');
 assert.equal(s2.scenario, 'anti_ad_request');
 assert.equal(s2.antiAd, true);
 assert.equal(s2.hasBasicFoundation, true);
 assert.equal(s2.language, 'ko');

 // 考级/已有基础
 const s3 = detectCommentScenario('学完五十音了想冲刺N2有方向吗', '日语备考交流');
 assert.equal(s3.scenario, 'exam_or_foundation');
 assert.equal(s3.language, 'ja');

 // 留学时间节点
 const s4 = detectCommentScenario('明年赴韩读研现在准备来得及吗', '韩国留学语言规划');
 assert.equal(s4.scenario, 'study_abroad_timeline');

 // 上班族
 const s5 = detectCommentScenario('上班族只有晚上和周末有空，怕坚持不下来', '在职学日语');
 assert.equal(s5.scenario, 'working_schedule');

 // 比价试听
 const s6 = detectCommentScenario('我刚听了一个试听，报价6k感觉有点贵', '韩语网课对比');
 assert.equal(s6.scenario, 'price_and_trial');
 // 5. 拦截冲鸭教育品牌零号红线（严禁提及公证处相关字样）
 assert.throws(
  () => assertCommentStyle(
   '我选的这家师资由长沙市麓山公证处公证，学起来挺放心。',
   {automatic: true, leadContent: '哪家机构师资靠谱'}
  ),
  /零号红线/
 );
 assert.doesNotThrow(() => assertCommentStyle(
  '挑课一定看正式合同敢不敢写明海归硕博师资标准（不达标直接三倍赔），课后单独建3v1小群逐句语音纠音才不怕踩坑。',
  {automatic: true, leadContent: '哪家机构师资靠谱'}
 ));
 // 6. senior-voice-16：严禁“人在东京回看”等生硬套话，同时放行自然亲和+轻引好老师话术
 assert.throws(
  () => assertCommentStyle(
   '人在东京回看，选日语课一定要看老师会不会现场纠音。',
   {automatic: true, leadContent: '日语网课求推荐'}
  ),
  /生硬套话开头/
 );
 assert.doesNotThrow(() => assertCommentStyle(
  '刚入门那阵我也差点啃教材啃到劝退，还好后来碰到一个特别耐心的留日老师，每天发语音一句句帮我抠声调和长音，跟着顺了两周突然就开窍啦~',
  {automatic: true, leadContent: '零基础想学日语求建议'}
 ));
});

test('确定性硬防线：精准拦截线上翻车话术并放行高质量自然回复', () => {
 // 1. 拦截避雷帖问“哪家”却把博主委屈安在路人头上
 assert.throws(
  () => assertCommentStyle(
   '太懂这种憋屈了，口头承诺不写进合同真的坑。我之前也踩过类似的，后来换了个老师。',
   {automatic: true, leadContent: '哪家', leadContext: '避雷韩语网课，口头承诺不写进合同'}
  ),
  /路人问“哪家/
 );
 // 放行自然围观避坑视角
 assert.doesNotThrow(() => assertCommentStyle(
  '这种口头承诺不写进协议的确实得躲远点，我报课前都是先要正式合同看退费和答疑条款，宁愿多听两节真直播试听再定。',
  {automatic: true, leadContent: '哪家', leadContext: '避雷韩语网课，口头承诺不写进合同'}
 ));

 // 2. 拦截对方说“不要广”还硬塞软广套话
 assert.throws(
  () => assertCommentStyle(
   '太懂这种纠结了，后来跟的老师没那些推销套路，学得挺踏实~',
   {automatic: true, leadContent: '姐妹们求推荐啊 不要广', leadContext: '自学完四十音想考topik'}
  ),
  /不要广/
 );
 // 放行纯干货降调建议
 assert.doesNotThrow(() => assertCommentStyle(
  '避开水军最管用的办法就是只约小班真直播试听，当场看老师给不给逐个纠音，凡是拼命催办分期、拿录播充直播的直接pass。',
  {automatic: true, leadContent: '姐妹们求推荐啊 不要广', leadContext: '自学完四十音想考topik'}
 ));

 // 3. 拦截已有基础/考级却机械套“专门带零基础”
 assert.throws(
  () => assertCommentStyle(
   '我选的班专门带零基础，入门带得挺细的。',
   {automatic: true, leadContent: '想系统学考TOPIK求建议', leadContext: '已经自学完四十音，想考TOPIK4'}
  ),
  /专门带零基础/
 );

 // 4. 拦截同账号最近 5 条评论撞开头（如连续“太懂这种”）
 assert.throws(
  () => assertCommentStyle(
   '太懂这种纠结了，试听多对比两家看看直播互动确实靠谱很多。',
   {
    automatic: true,
    leadContent: '试听了两家还在纠结',
    recent: ['太懂这种头大了，之前选课我也挑花眼，看合同和退费条款最稳妥。']
   }
  ),
  /开头“太懂这种”与当前账号近期评论重复/
 );
 // 5. 拦截冲鸭教育品牌零号红线（严禁提及公证处相关字样）
 assert.throws(
  () => assertCommentStyle(
   '我选的这家师资由长沙市麓山公证处公证，学起来挺放心。',
   {automatic: true, leadContent: '哪家机构师资靠谱'}
  ),
  /零号红线/
 );
 assert.doesNotThrow(() => assertCommentStyle(
  '挑课一定看正式合同敢不敢写明海归硕博师资标准（不达标直接三倍赔），课后单独建3v1小群逐句语音纠音才不怕踩坑。',
  {automatic: true, leadContent: '哪家机构师资靠谱'}
 ));
 // 6. senior-voice-16：严禁“人在东京回看”等生硬套话，同时放行自然亲和+轻引好老师话术
 assert.throws(
  () => assertCommentStyle(
   '人在东京回看，选日语课一定要看老师会不会现场纠音。',
   {automatic: true, leadContent: '日语网课求推荐'}
  ),
  /生硬套话开头/
 );
 assert.doesNotThrow(() => assertCommentStyle(
  '刚入门那阵我也差点啃教材啃到劝退，还好后来碰到一个特别耐心的留日老师，每天发语音一句句帮我抠声调和长音，跟着顺了两周突然就开窍啦~',
  {automatic: true, leadContent: '零基础想学日语求建议'}
 ));
});
