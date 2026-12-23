const KEY="gravacao/aula-2212.mp4";const EXPIRA=Date.parse("2026-12-24T13:15:00Z");
export async function onRequestGet({request,env}){
 if(Date.now()>EXPIRA)return new Response("A gravação saiu do ar.",{status:410,headers:{"Content-Type":"text/plain; charset=utf-8"}});
 const range=request.headers.get("range");
 let opts={};
 if(range){const m=/bytes=(\d*)-(\d*)/.exec(range);if(m){if(m[1]){opts.range={offset:Number(m[1])};if(m[2])opts.range.length=Number(m[2])-Number(m[1])+1}else if(m[2])opts.range={suffix:Number(m[2])}}}
 const obj=await env.MEMBROS_VIDEOS.get(KEY,opts);
 if(!obj)return new Response("Vídeo ainda subindo.",{status:404});
 const h=new Headers({"Content-Type":"video/mp4","Accept-Ranges":"bytes","Cache-Control":"private, no-store"});
 if(opts.range&&obj.range){const off=obj.range.offset||0;const len=obj.range.length||(obj.size-off);h.set("Content-Range",`bytes ${off}-${off+len-1}/${obj.size}`);h.set("Content-Length",String(len));return new Response(obj.body,{status:206,headers:h})}
 h.set("Content-Length",String(obj.size));return new Response(obj.body,{headers:h});
}