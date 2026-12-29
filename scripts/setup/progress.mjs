// The installer also runs with redirected output. Keep logs readable without
// hiding a stalled connection or printing a line for every chunk.
export function formatBytes(value){
  const unit=value>=1e9?3:value>=1e6?2:value>=1e3?1:0;
  return (value/1000**unit).toFixed(unit?1:0)+' '+['B','KB','MB','GB'][unit];
}

function clock(seconds){
  const n=Math.ceil(seconds);
  const two=x=>String(x).padStart(2,'0');
  return (n>=3600?Math.floor(n/3600)+':':'')+two(Math.floor(n/60)%60)+':'+two(n%60);
}

export function meter({total,initial=0,stream=process.stdout,now=()=>performance.now(),status}={}){
  let start=now(),lastChange=start,lastBytes=initial,base=initial,lastPrint=-Infinity,lastStep=-1;
  let firstData;
  const tty=stream.isTTY;
  return (value,done=false)=>{
    const t=now();
    const bytes=typeof value==='number'?value:undefined;
    const fraction=total>0&&bytes!==undefined?Math.min(1,bytes/total):null;
    if(!done&&fraction===1)return;
    const step=fraction===null?0:Math.floor(fraction*4);
    if(bytes<lastBytes){base=bytes;start=t;firstData=undefined;} // server restarted the transfer
    if(bytes>base)firstData??=t;
    if(bytes!==lastBytes){lastChange=t;lastBytes=bytes;}
    if(!done&&step===lastStep&&t-lastPrint<(tty?200:8000))return;
    lastPrint=t;lastStep=step;
    const elapsed=Math.floor((t-start)/1000),wait=Math.floor((t-lastChange)/1000);
    const active=(t-firstData)/1000;
    const note=status?.();
    const narrow=tty&&stream.columns<(note?98:77);
    const width=narrow?10:20;
    let line='  ';
    if(fraction!==null){
      const fill=Math.floor(fraction*width);
      line+='['+'#'.repeat(fill)+'-'.repeat(width-fill)+'] '+String(Math.floor(fraction*100)).padStart(3)+'%  ';
    }else if(!done)line+='['+'|/-\\'[Math.floor(t/250)%4]+'] ';
    if(bytes===undefined)line+=value+'  '+clock(elapsed);
    else{
      line+=formatBytes(bytes)+(total?' / '+formatBytes(total):'');
      if(bytes===base)line+=(done?'  已等待 ':'  等待数据 ')+clock(elapsed);
      else if(!done&&wait>=3)line+='  无新数据 '+clock(wait);
      else if(active>=0.5&&bytes>base){
        const rate=(bytes-base)/active;
        line+='  '+formatBytes(rate)+'/s';
        if(!done&&!narrow&&total>bytes)line+='  剩余 '+clock((total-bytes)/rate);
      }
    }
    if(note)line+='  '+note;
    if(tty){stream.cursorTo(0);stream.clearLine(0);}
    stream.write(line+(done||!tty?'\n':''));
  };
}

export async function withProgress(options,read,work){
  const draw=meter(options);
  draw(read());
  const timer=setInterval(()=>draw(read()),250);
  try{return await work();}
  finally{clearInterval(timer);draw(read(true),true);}
}
