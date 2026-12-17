/* Lottery-only, encrypted ephemeral Supabase Broadcast transport, protocol v1.
 * No database writes, user accounts, or external client script.
 * The 100-bit pairing code is shared only with the intended display.
 */
(function () {
  'use strict';
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  const unhex = s => Uint8Array.from(s.match(/../g) || [], x => parseInt(x,16));
  const enc = new TextEncoder(), dec = new TextDecoder();
  const digest = s => crypto.subtle.digest('SHA-256', enc.encode(s));
  const makeCode = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), b => alphabet[b & 31]).join('');
  const normalize = s => String(s).toUpperCase().replace(/[\s-]/g,'');
  const valid = s => /^[0-9A-HJKMNP-TV-Z]{20}$/.test(s);
  const format = s => s.match(/.{1,4}/g).join('-');
  const encode = a => btoa(Array.from(a, b => String.fromCharCode(b)).join(''));
  const decode = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const allowed = {
    controller: new Set(['SYNC','START_DRAW','FINISH_SESSION','PONG']),
    display: new Set(['REQUEST_SYNC','SYNC_ACK','DRAW_ACK','PING'])
  };
  function open({code, role, onReady, onMessage, onClose}) {
    let ws, topic, key, stopped=false, joined=false, seq=0, ref=0, joinRef, timer=0;
    let sendQueue=Promise.resolve(), receiveQueue=Promise.resolve(), lastBeat=0;
    const waiting=new Map(), received=new Map(), instance=hex(crypto.getRandomValues(new Uint8Array(16)));
    const other=role==='controller'?'display':'controller';
    const abort=new AbortController();
    function shutdown(reason, notify) {
      if(stopped)return;
      stopped=true;joined=false;clearInterval(timer);abort.abort();waiting.clear();
      if(ws) {ws.onopen=ws.onmessage=ws.onerror=ws.onclose=null;try{ws.close()}catch{}}
      if(notify)onClose(reason);
    }
    function push(event,payload,where=topic,track=true) {
      if(stopped||!ws||ws.readyState!==1)throw Error('WebSocket not open');
      const r=String(++ref);
      if(event==='phx_join')joinRef=r;
      if(track)waiting.set(r,{event,at:Date.now()});
      ws.send(JSON.stringify({topic:where,event,payload,ref:r,join_ref:where==='phoenix'?null:joinRef}));
    }
    async function receive(frame) {
      if(stopped||!joined||frame.topic!==topic||frame.payload?.event!=='draw-v1')return;
      const p=frame.payload.payload;
      if(!p||typeof p.iv!=='string'||!/^[0-9a-f]{24}$/.test(p.iv)||typeof p.data!=='string'||p.data.length>180000)return;
      let packet;
      try {
        const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(p.iv)},key,decode(p.data));
        packet=JSON.parse(dec.decode(raw));
      }catch{return}
      if(stopped||!packet||packet.role!==other||!allowed[other].has(packet.m?.type)||typeof packet.from!=='string'||!/^[a-f0-9]{32}$/.test(packet.from)||!Number.isSafeInteger(packet.n)||packet.n<1||!Number.isFinite(packet.at)||Math.abs(Date.now()-packet.at)>600000)return;
      if(packet.to!==instance&&!(role==='controller'&&packet.to==='*'&&packet.m.type==='REQUEST_SYNC'))return;
      if(packet.n<=(received.get(packet.from)||0))return;
      if(!received.has(packet.from)&&received.size>=256)return;
      received.set(packet.from,packet.n);
      onMessage(packet.m,packet.from);
    }
    function send(m,to) {
      if(!joined||stopped||!allowed[role].has(m?.type)||typeof to!=='string')return false;
      const packet={role,from:instance,to,n:++seq,at:Date.now(),m};
      sendQueue=sendQueue.then(async()=>{
        if(stopped||!joined)return;
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,enc.encode(JSON.stringify(packet)));
        if(!stopped&&joined)push('broadcast',{type:'broadcast',event:'draw-v1',payload:{iv:hex(iv),data:encode(new Uint8Array(data))}});
      }).catch(()=>shutdown('暗号化または送信に失敗しました。',true));
      return true;
    }
    (async()=>{
      try {
        if(!valid(code)||!crypto.subtle)throw Error('接続コードまたはHTTPSの設定が無効です。');
        const [room,secret,response]=await Promise.all([digest('TLB-draw-room-v1:'+code),digest('TLB-draw-key-v1:'+code),fetch('/api/draw-config',{cache:'no-store',signal:abort.signal})]);
        if(stopped)return;
        if(!response.ok)throw Error('通信設定を読み込めません（HTTP '+response.status+'）。');
        const config=await response.json();
        key=await crypto.subtle.importKey('raw',secret,{name:'AES-GCM'},false,['encrypt','decrypt']);
        if(stopped)return;
        topic='realtime:tlb-draw-v1-'+hex(room);
        const url=new URL('/realtime/v1/websocket',config.url);url.protocol='wss:';
        url.searchParams.set('apikey',config.key);url.searchParams.set('vsn','1.0.0');
        ws=new WebSocket(url);
        ws.onopen=()=>{
          try{push('phx_join',{config:{broadcast:{ack:true,self:false},presence:{enabled:false},postgres_changes:[],private:false},...(!config.key.startsWith('sb_publishable_')?{access_token:config.key}:{})});lastBeat=Date.now()}catch{shutdown('チャンネル接続に失敗しました。',true)}
        };
        ws.onmessage=e=>{
          let f;try{f=JSON.parse(e.data)}catch{return}
          if(f.event==='phx_reply'){
            const w=waiting.get(f.ref);if(!w)return;
            waiting.delete(f.ref);
            if(f.payload?.status!=='ok'){shutdown(w.event==='phx_join'?'Realtimeチャンネルに参加できません。':'Realtime送信に失敗しました。',true);return}
            if(w.event==='phx_join'&&!joined){joined=true;onReady()}
          }else if(f.event==='broadcast'){
            receiveQueue=receiveQueue.then(()=>receive(f)).catch(()=>shutdown('受信処理に失敗しました。',true));
          }else if((f.event==='phx_error'||f.event==='phx_close')&&f.topic===topic){shutdown('Realtimeチャンネルが切断されました。',true)}
        };
        ws.onerror=()=>shutdown('WebSocket通信エラー。',true);
        ws.onclose=()=>shutdown('WebSocketが切断されました。',true);
        const started=Date.now();
        timer=setInterval(()=>{
          if(stopped)return;
          const now=Date.now();
          if(!joined&&now-started>15000){shutdown('Realtime接続タイムアウト。',true);return}
          for(const w of waiting.values())if(now-w.at>12000){shutdown('Realtime応答タイムアウト。',true);return}
          if(ws.readyState===1&&now-lastBeat>=20000){
            try{push('heartbeat',{},'phoenix');lastBeat=now}catch{shutdown('通信維持に失敗しました。',true)}
          }
        },1000);
      }catch(e){if(!stopped)shutdown(e.message||'Realtime初期化失敗。',true)}
    })();
    return {send,close:()=>shutdown('',false),instance};
  }
  window.DrawWire={open,makeCode,normalize,valid,format};
})();
