const HASH="21ec24b1bf719806c820126c9b8f7b5b0df763863b38caf18d06e4a6038e77e2";const KEY="gravacao/aula-2212.mp4";
async function ok(req){const s=req.headers.get("x-secret")||"";const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));return [...new Uint8Array(d)].map(b=>b.toString(16).padStart(2,"0")).join("")===HASH}
export async function onRequestPost({request,env}){
 if(!await ok(request))return new Response("no",{status:401});
 const a=new URL(request.url).searchParams.get("a");
 if(a==="start"){const u=await env.MEMBROS_VIDEOS.createMultipartUpload(KEY,{httpMetadata:{contentType:"video/mp4"}});return Response.json({uploadId:u.uploadId})}
 const id=request.headers.get("x-upload-id");
 const up=env.MEMBROS_VIDEOS.resumeMultipartUpload(KEY,id);
 if(a==="part"){const n=Number(request.headers.get("x-part"));const p=await up.uploadPart(n,request.body);return Response.json({partNumber:p.partNumber,etag:p.etag})}
 if(a==="complete"){const parts=await request.json();const o=await up.complete(parts);return Response.json({ok:true,size:o.size})}
 return new Response("bad",{status:400});
}