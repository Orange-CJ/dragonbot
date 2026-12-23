'use strict';
// The recorder receives only the current, already-visible call. Never read
// the address bar, invitation, other apps, or a camera that is not shared.
window.AstraCallFilm=function({avatar,preview,state}){
  const W=720,H=1280,fps=20;
  const make=()=>Object.assign(document.createElement('canvas'),{width:W,height:H});
  const canvas=make(),sky=make(),g=canvas.getContext('2d',{alpha:false}),b=sky.getContext('2d',{alpha:false});
  if(!g||!b||!canvas.captureStream)throw Error('canvas');
  const fonts='"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif';
  const light='#f5f4ff',accent='#c9ceff';
  const disc=(c,x,y,r)=>{c.beginPath();c.arc(x,y,r,0,2*Math.PI);};
  function star(c,x,y,r,color){
    c.save();c.translate(x,y);c.scale(r,r);c.beginPath();c.moveTo(0,-1);
    for(let i=0;i<4;i++){c.quadraticCurveTo(.07,-.07,1,0);c.rotate(Math.PI/2);}
    c.fillStyle=color;c.fill();c.restore();
  }
  function box(x,y,w,h,r){
    g.beginPath();g.moveTo(x+r,y);g.arcTo(x+w,y,x+w,y+h,r);g.arcTo(x+w,y+h,x,y+h,r);
    g.arcTo(x,y+h,x,y,r);g.arcTo(x,y,x+w,y,r);g.closePath();
  }
  function write(text,x,y,font,color=light,align='left'){
    g.fillStyle=color;g.font=font;g.textAlign=align;g.textBaseline='middle';g.fillText(text,x,y);
  }
  function background(){
    const gradient=b.createLinearGradient(0,0,120,H);
    gradient.addColorStop(0,'#10142a');gradient.addColorStop(.5,'#272548');gradient.addColorStop(1,'#0c1228');
    b.fillStyle=gradient;b.fillRect(0,0,W,H);
    const glow=b.createRadialGradient(359,394,20,362,412,560);
    glow.addColorStop(0,'#9795d870');glow.addColorStop(1,'#4c4e9000');
    b.fillStyle=glow;b.fillRect(0,0,W,H);
    for(let i=0;i<143;i++){
      const x=(7+i*307.3+i*i*5.6)%W,y=(71+i*71.7+i*i*11.4)%H;
      disc(b,x,y,.55+(i%7)/5);b.fillStyle=i%3?'#d1ceff53':'#f9f8ff94';b.fill();
    }
    for(const [x,y,r] of [[611,171,9],[99,749,8],[62,304,5],[593,1094,7],[242,1207,4]]){
      star(b,x,y,r,'#dedfffbd');
    }
    for(let n=0;n<4;n++){
      b.beginPath();b.ellipse(350,465,875+n*17,509+n*20,-.72,0,Math.PI*2);
      b.lineWidth=1;b.strokeStyle='#ccceff19';b.stroke();
    }
  }
  background();
  function face(x,y,r){
    g.save();disc(g,x,y,r);g.clip();g.fillStyle='#403d6c';g.fillRect(x-r,y-r,2*r,2*r);
    if(!avatar.hidden&&avatar.complete&&avatar.naturalWidth>0){
      const h=r*2*1.49,w=avatar.naturalWidth*h/avatar.naturalHeight;
      g.drawImage(avatar,x-r*4.18,y-r*1.10,w,h);
    }else star(g,x,y,.4*r,light);
    g.restore();disc(g,x,y,r);g.strokeStyle='#f2efffb5';g.lineWidth=2;g.stroke();
  }
  function portrait(time,level){
    const y=414;
    for(let i=0;i<4;i++){
      const radius=209+i*21+level*9;
      g.save();g.translate(360,y);g.rotate(time*.035*(i%2?1:-1)+i*.28);
      disc(g,0,0,radius);g.lineWidth=i===0?2:1;g.strokeStyle=i===0?'#e6e2ff72':'#dad7ff55';
      if(i%2)g.setLineDash([3,6]);
      g.stroke();
      if(i===0||i===3)star(g,0,-radius,i===0?15:8,light);
      if(i===2)star(g,-radius,0,11,light);
      g.restore();
    }
    face(360,y,180);
    write('Astra',360,736,'normal 80px Georgia,serif',light,'center');
  }
  function camera(){
    const vw=preview.videoWidth,vh=preview.videoHeight;
    const scale=Math.min(646/vw,660/vh),w=Math.round(vw*scale),h=Math.round(vh*scale);
    g.save();
    try{
      g.translate(W/2,463);
      if(preview.dataset.facing==='user')g.scale(-1,1);
      box(-w/2,-h/2,w,h,32);g.clip();
      g.drawImage(preview,-w/2,-h/2,w,h);
      g.strokeStyle='#f6f3ff77';g.lineWidth=3;g.stroke();
    }finally{g.restore();}
  }
  // Only the caption text visible in this take is eligible. Split by glyph
  // width so Chinese, Japanese and Latin names fit the same portrait frame.
  let lastWords='',layout=[];
  function captions(text){
    if(text!==lastWords){
      lastWords=text;layout=[];
      const chunks=text.trim().split('\n').filter(Boolean).slice(-2);
      for(const block of chunks){
        const who=block.startsWith('你　')?'你':'Astra';
        const value=block.replace(/^(?:你|Astra)　/u,'');
        const font=(who==='你'?'400 31px ':'500 35px ')+fonts;
        const lines=[];let line='';g.font=font;
        for(const ch of value){
          if(line&&g.measureText(line+ch).width>535){lines.push(line);line='';}
          line+=ch;
        }
        if(line)lines.push(line);
        const max=chunks.length>1?3:6;
        if(lines.length>max){
          lines.splice(0,lines.length-max);
          lines[0]='…'+Array.from(lines[0]).slice(1).join('');
        }
        if(lines.length)layout.push({who,lines,font});
      }
    }
    const h=layout.reduce((n,{lines})=>n+lines.length*47+22,0);
    if(!h)return;
    let y=1038-h/2+21;
    box(33,y-41,654,h+24,28);g.fillStyle='#0b0e2680';g.fill();g.strokeStyle='#c2c7ff33';g.lineWidth=1;g.stroke();
    for(const {who,lines,font} of layout){
      const mine=who==='你';
      write(who,52,y,'500 22px '+fonts,mine?'#9cdcde':'#c8c2ff');
      for(const line of lines){write(line,135,y,font,mine?'#d9dbea':light);y+=47;}
      y+=22;
    }
  }
  function render(){
    const {sharing,elapsed,clock,muted,caption,level}=state();
    // The screen track is for Live only. Never composite it into the saved film.
    const picture=sharing&&preview.dataset.facing!=='screen'&&preview.videoWidth>0&&preview.videoHeight>0&&preview.readyState>=2;
    g.drawImage(sky,0,0);
    if(picture){
      face(69,70,33);
      write('Astra',119,70,'normal 45px Georgia,serif');
      try{camera();}catch{portrait(elapsed,level);}
    }else{
      star(g,61,69,18,accent);
      write(preview.dataset.facing==='screen'?'屏幕共享':'语音通话',96,69,'500 26px '+fonts,accent);
      portrait(elapsed,level);
    }
    write(clock,674,70,'500 27px '+fonts,accent,'right');
    const y=caption?820:925;
    if(muted)write('麦克风已静音',360,y,'500 24px '+fonts,accent,'center');
    else{
      g.lineCap='round';g.strokeStyle='#d8d8ff';g.lineWidth=5;
      for(let i=-17;i<=17;i++){
        const a=Math.abs(i)/18,amp=Math.sin(elapsed*7.1+i*1.2);
        const h=1.5+(1-a*a)*(2+level*22)*(.62+.38*amp);
        g.beginPath();g.moveTo(360+i*10,y-h);g.lineTo(360+i*10,y+h);g.stroke();
      }
    }
    captions(caption);
  }
  render();
  const stream=canvas.captureStream(fps);
  const [track]=stream.getVideoTracks();
  if(!track)throw Error('no video');
  let timer;
  return {track,start(failed){
    render();
    timer=setInterval(()=>{
      try{if(track.readyState==='ended')throw Error('ended');render();}
      catch{clearInterval(timer);failed();}
    },1000/fps);
  },close(){
    clearInterval(timer);track.stop();
    sky.width=canvas.width=1;sky.height=canvas.height=1;layout=[];lastWords='';
  }};
};
