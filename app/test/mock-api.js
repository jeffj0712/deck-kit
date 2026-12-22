// 假的 Anthropic Messages API：依序回覆預先寫好的內容，記下每次請求。
import http from 'node:http'
export async function mock(script){
  const reqs=[]; let n=0
  const srv=http.createServer((q,r)=>{let b='';q.on('data',d=>b+=d).on('end',()=>{
    const body=b?JSON.parse(b):{}; reqs.push({url:q.url,headers:q.headers,body})
    if(q.method!=='POST'||!q.url.includes('/messages')||q.url.includes('count_tokens')){r.setHeader('content-type','application/json');return r.end(JSON.stringify({input_tokens:1,data:[]}))}
    if(!body.stream){r.setHeader('content-type','application/json');return r.end(JSON.stringify({type:'message',id:'m',role:'assistant',model:body.model,content:[],usage:{input_tokens:1,output_tokens:1}}))}
    const main=(body.tools||[]).length>3, blocks=main?(script[n++]||[{type:'text',text:'完成'}]):[{type:'text',text:'ok'}]
    if(typeof blocks==='number'){r.writeHead(blocks,{'content-type':'application/json'});return r.end(JSON.stringify({type:'error',error:{type:'api_error',message:'mock '+blocks}}))} // 數字：回這個錯誤碼
    r.writeHead(200,{'content-type':'text/event-stream'}); const s=(t,d)=>r.write(`event: ${t}\ndata: ${JSON.stringify({type:t,...d})}\n\n`)
    s('message_start',{message:{id:'m'+n,type:'message',role:'assistant',model:body.model,content:[],stop_reason:null,usage:{input_tokens:1,output_tokens:1}}})
    blocks.forEach((c,i)=>{ if(c.type==='text'){s('content_block_start',{index:i,content_block:{type:'text',text:''}});s('content_block_delta',{index:i,delta:{type:'text_delta',text:c.text}})}
      else{s('content_block_start',{index:i,content_block:{type:'tool_use',id:'tu_'+n+i,name:c.name,input:{}}});s('content_block_delta',{index:i,delta:{type:'input_json_delta',partial_json:JSON.stringify(c.input)}})}
      s('content_block_stop',{index:i})})
    s('message_delta',{delta:{stop_reason:blocks.some(c=>c.type==='tool_use')?'tool_use':'end_turn'},usage:{output_tokens:5}});s('message_stop',{});r.end()})})
  await new Promise(k=>srv.listen(0,'127.0.0.1',k)); return {url:`http://127.0.0.1:${srv.address().port}`,reqs,close:()=>srv.closeAllConnections()||srv.close()}
}
