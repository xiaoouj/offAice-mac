// A single indexed relief surface is reused across the deck. At rest an ordinary
// alpha-matted image is pixel-aligned with the projection, with no frame loop.
const vertex=`#version 300 es
precision highp float;
uniform highp sampler2D depthMap;
uniform vec2 look;
uniform float aspect;
out vec2 uv;
out float near;
void main(){
  uv=vec2(gl_VertexID%161,gl_VertexID/161)/vec2(160.,256.);
  // A small footprint prevents hair-thin silhouettes from folding across the mesh.
  float d=textureLod(depthMap,uv,3.).r;
  near=d;
  // The rear of the subject is already in front of the foil. Preserve the
  // extra clearance above horns and hair when looking from below.
  vec3 p=vec3(uv.x-.5,(.5-uv.y)*aspect, .055+.25*d);
  float yaw=look.x*.186, pitch=look.y*.116;
  vec3 turned=vec3(cos(yaw)*p.x+sin(yaw)*p.z,p.y,-sin(yaw)*p.x+cos(yaw)*p.z);
  vec3 eye=vec3(turned.x,cos(pitch)*turned.y-sin(pitch)*turned.z,
                sin(pitch)*turned.y+cos(pitch)*turned.z);
  eye.y=mix(p.y,eye.y,smoothstep(0.,.115,uv.y));
  float w=1.-eye.z*.05*min(1.,length(look))*smoothstep(0.,.115,uv.y);
  gl_Position=vec4(eye.x*2.,eye.y*2./aspect,-eye.z,w);
}`;
const fragment=`#version 300 es
precision highp float;
uniform sampler2D albedo;
uniform sampler2D depthMap;
uniform vec2 look;
uniform float light;
in vec2 uv;
in float near;
out vec4 result;
void main(){
  vec4 tex=texture(albedo,uv);
  if(tex.a<.004)discard;
  vec2 delta=vec2(.009,0.);
  vec2 slope=vec2(
    textureLod(depthMap,uv-delta.xy,2.).r-textureLod(depthMap,uv+delta.xy,2.).r,
    textureLod(depthMap,uv-delta.yx,2.).r-textureLod(depthMap,uv+delta.yx,2.).r);
  vec3 normal=normalize(vec3(slope*6.,1.));
  // Only a soft, moving rim responds to the surface normals. No printed
  // grid, stars or coating are composited over skin or fabric.
  float rim=pow(max(0.,dot(normal.xy,look)),2.)*(1.-near*.65);
  vec3 tint=mix(vec3(.40,.75,1.),vec3(1.,.76,.49),uv.x);
  vec3 rgb=tex.rgb*(1.+.055*dot(normal.xy,look)*light)+tint*rim*.23*tex.a*light;
  result=vec4(min(rgb,vec3(tex.a)),tex.a);
}`;

function createStage(){
  const canvas=document.createElement('canvas');
  canvas.className='relief-mesh';
  const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,premultipliedAlpha:true,depth:true,preserveDrawingBuffer:true});
  if(!gl)return;
  const program=gl.createProgram()!;
  for(const [kind,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const){
    const shader=gl.createShader(kind)!;
    gl.shaderSource(shader,source);
    gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader)??'Shader compile failed');
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program)??'Shader link failed');
  gl.useProgram(program);
  const indices=new Uint16Array(160*256*6);
  for(let row=0,k=0;row<256;row++)for(let col=0;col<160;col++,k+=6){
    const i=row*161+col;
    indices.set([i,i+161,i+1,i+1,i+161,i+162],k);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
  gl.enable(gl.DEPTH_TEST);
  const uniform=(name:string)=>gl.getUniformLocation(program,name);
  const view=uniform('look'),strength=uniform('light'),shape=uniform('aspect');
  const textures=[gl.createTexture(),gl.createTexture()];
  gl.uniform1i(uniform('albedo'),0);gl.uniform1i(uniform('depthMap'),1);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
  const detach=()=>{canvas.parentElement?.parentElement?.removeAttribute('data-mesh');canvas.remove();};
  canvas.addEventListener('webglcontextlost',()=>{detach();shared=undefined;});
  return {
    canvas,detach,
    attach(slot:HTMLElement,art:HTMLImageElement,map:HTMLImageElement){
      detach();
      canvas.width=art.naturalWidth;canvas.height=art.naturalHeight;
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.uniform1f(shape,canvas.height/canvas.width);
      [art,map].forEach((image,i)=>{
        gl.activeTexture(gl.TEXTURE0+i);
        gl.bindTexture(gl.TEXTURE_2D,textures[i]);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
        gl.generateMipmap(gl.TEXTURE_2D);
      });
      if(gl.getError()!==gl.NO_ERROR)throw Error('Portrait texture upload failed');
      slot.appendChild(canvas);
    },
    draw(x:number,y:number,light:number){
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.uniform2f(view,x,y);gl.uniform1f(strength,light);
      gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_SHORT,0);
      canvas.parentElement?.parentElement?.setAttribute('data-mesh','active');
    }
  };
}
let shared:ReturnType<typeof createStage>;
export function watchRelief(slot:HTMLElement,map:HTMLImageElement){
  const portrait=slot.parentElement!,card=slot.closest<HTMLElement>('.prism-card')!;
  const art=portrait.querySelector('img')!;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const root=document.documentElement;
  let aimX=0,aimY=0,x=0,y=0,frame=0,hover=false,failed=false;
  function enabled(){
    const p=root.dataset;
    return !reduced.matches&&p.codexPrismHologram==='1'&&p.codexPrismCardtilt!=='0'&&!p.codexPrismPerfMode&&
      !['off','reduced'].includes(p.codexPrismMotion??'')&&!card.classList.contains('flipped')&&
      p.codexPrismDepth!=='0'&&!document.hidden;
  }
  function stop(){
    cancelAnimationFrame(frame);frame=0;hover=false;aimX=aimY=x=y=0;
    if(shared?.canvas.parentElement===slot)shared.detach();
  }
  function draw(){
    frame=0;
    if(!shared||shared.canvas.parentElement!==slot||!enabled()){stop();return;}
    const gain=Number(root.dataset.codexPrismDepth??78)/78;
    const a=aimX*gain,b=aimY*gain;
    x+=(a-x)*.27;y+=(b-y)*.27;
    const moving=Math.abs(a-x)+Math.abs(b-y)>.002;
    if(!hover&&!moving){stop();return;}
    shared.draw(x,y,root.dataset.codexPrismCardglint==='0'?0:Number(root.style.getPropertyValue('--codex-prism-foil')||.76));
    if(moving)frame=requestAnimationFrame(draw);
  }
  function start(){
    if(frame||!hover||failed||!enabled()||!map.naturalWidth||!art.naturalWidth)return;
    try{
      shared??=createStage();
      if(!shared){failed=true;return;}
      if(shared.canvas.parentElement!==slot)shared.attach(slot,art,map);
      frame=requestAnimationFrame(draw);
    }catch(error){failed=true;stop();console.warn('Portrait relief unavailable',error);}
  }
  function move(e:PointerEvent){
    if(e.pointerType==='touch')return;
    const r=card.getBoundingClientRect();
    aimX=Math.max(-1,Math.min(1,2*(e.clientX-r.left)/r.width-1));
    aimY=Math.max(-1,Math.min(1,2*(e.clientY-r.top)/r.height-1));
    hover=true;start();
  }
  function leave(){
    hover=false;aimX=aimY=0;
    if(!frame&&shared?.canvas.parentElement===slot)frame=requestAnimationFrame(draw);
  }
  const sync=()=>enabled()?start():stop();
  const observer=new MutationObserver(sync);
  observer.observe(root,{attributes:true,attributeFilter:['data-codex-prism-depth','data-codex-prism-hologram','data-codex-prism-motion','data-codex-prism-cardtilt','data-codex-prism-cardglint','data-codex-prism-perf-mode']});
  observer.observe(card,{attributes:true,attributeFilter:['class']});
  card.addEventListener('pointermove',move);card.addEventListener('pointerleave',leave);card.addEventListener('pointercancel',stop);
  reduced.addEventListener('change',sync);document.addEventListener('visibilitychange',sync);
  map.addEventListener('load',start);art.addEventListener('load',start);
  return ()=>{
    observer.disconnect();stop();
    card.removeEventListener('pointermove',move);card.removeEventListener('pointerleave',leave);card.removeEventListener('pointercancel',stop);
    reduced.removeEventListener('change',sync);document.removeEventListener('visibilitychange',sync);
    map.removeEventListener('load',start);art.removeEventListener('load',start);
  };
}
