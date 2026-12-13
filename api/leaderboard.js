const FIND_MATCH_URL="https://congdong.ff.garena.vn/league-score-api/player/find-match";
const MATCH_URL="https://congdong.ff.garena.vn/league-score-api/match";
async function post(url,body){
 const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const raw=await r.text();let d;try{d=JSON.parse(raw)}catch{throw Error("Garena trả dữ liệu không phải JSON (HTTP "+r.status+").")}
 if(!r.ok){if(r.status===401)throw Error("Garena trả 401: API yêu cầu xác thực. Bản test không dùng cookie cá nhân.");if(r.status===403)throw Error("Garena trả 403: máy chủ không được cấp quyền truy cập API.");if(r.status===429)throw Error("Garena giới hạn tần suất (429). Hãy thử lại sau.");throw Error(d.message||("Garena API lỗi HTTP "+r.status))}
 return d;
}
function overlap(a,b){const s=new Set(a);return b.filter(x=>s.has(x)).length}
function aggregate(rows){
 const teams=[];
 for(const r of rows){
  const ids=(r.playerAccountIds||[]).filter(Boolean).map(String), names=(r.accountNames||[]).filter(Boolean).map(String);
  if(!ids.length&&!names.length)continue;
  let t=teams.find(x=>!x.gameIds.has(r.matchId)&&overlap(x.ids,ids)>=2);
  if(!t){t={ids:[],members:[],names:[],gameIds:new Set(),booyah:0,elims:0,pts:0};teams.push(t)}
  ids.forEach(x=>{if(!t.ids.includes(x))t.ids.push(x)});
  names.forEach(x=>{if(!t.members.includes(x))t.members.push(x)});
  if(r.teamName&&!t.names.includes(r.teamName))t.names.push(r.teamName);
  if(t.gameIds.has(r.matchId))continue;
  t.gameIds.add(r.matchId);t.booyah+=Number(r.booyah||0);t.elims+=Number(r.kill||0);t.pts+=Number(r.score||0);
 }
 return teams.map(t=>({teamName:t.names[0]||t.members[0]||"TEAM CHƯA ĐẶT TÊN",members:t.members,booyah:t.booyah,elims:t.elims,games:t.gameIds.size,pts:t.pts}))
 .sort((a,b)=>b.pts-a.pts||b.booyah-a.booyah||b.elims-a.elims);
}
module.exports=async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 if(req.method==="GET")return res.status(200).json({ok:true,service:"VLVT STUDIO leaderboard API",message:"Backend đang chạy. Gửi POST với accountId, startTime, endTime để tra cứu."});
 if(req.method!=="POST")return res.status(405).json({error:"Chỉ hỗ trợ POST."});
 try{
  const {accountId,startTime,endTime}=req.body||{};
  if(!/^\d+$/.test(String(accountId||"")))return res.status(400).json({error:"UID không hợp lệ."});
  const s=Number(startTime),e=Number(endTime);
  if(!Number.isFinite(s)||!Number.isFinite(e)||e<=s)return res.status(400).json({error:"Khoảng thời gian không hợp lệ."});
  if(e-s>7*86400)return res.status(400).json({error:"Mỗi lần chỉ tra cứu tối đa 7 ngày."});
  const found=await post(FIND_MATCH_URL,{accountId:String(accountId),startTime:s,endTime:e});
  const matches=Array.isArray(found.matches)?found.matches.slice(0,60):[];
  if(!matches.length)return res.status(200).json({matchesFound:0,processedMatches:0,teams:[]});
  const details=await Promise.all(matches.map(async m=>{try{return (await post(MATCH_URL,{matchId:String(m.id)})).match||null}catch{return null}}));
  const rows=[];for(const m of details)if(m&&Array.isArray(m.ranks))for(const rank of m.ranks)rows.push({...rank,matchId:String(m.id)});
  return res.status(200).json({matchesFound:matches.length,processedMatches:details.filter(Boolean).length,teams:aggregate(rows)});
 }catch(err){return res.status(502).json({error:err.message||"Không thể lấy dữ liệu trận."})}
};