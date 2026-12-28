// Renders the pictures in `frontend/public/art` with a small path tracer in a
// headless browser. The application only ever loads the finished pictures.
//
//   node scripts/art/render.mjs [shapes|areas|signals|desk|items|scenes|turns] [name]
//
// It needs a GPU and `cwebp`. A full run takes about ten minutes.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { areas, desk, items, scenes, signals } from "./objects.mjs";
import { helpers, shapes, turning } from "./shapes.mjs";

const art = fileURLToPath(
  new URL("../../frontend/public/art/", import.meta.url),
);
/** The Vault is a service of its own and keeps its pictures. */
const vault =
  "../../../.local/vault-preview/engine/src/components/personal-vault/art/";
const convert = promisify(execFile);
const light = { c1: "#e9e8e5", c2: "#17181b", c3: "#8d8f94", c4: "#ffcc14" };
const dark = {
  c1: "#5d6067",
  c2: "#eeeeea",
  c3: "#9a9ca2",
  c4: "#ffcc14",
  shade: 0.8,
};
// Pure red marks the part to color. The filters in `art.tsx` replace it.
const tinted = { ...light, c3: "#cc0000" };

/** The body takes the color, and the parts in ink turn to paper. */
const toned = {
  red: { c1: "#d8281c", c2: "#fdfdfc" },
  orange: { c1: "#ef8a00", c2: "#fdfdfc" },
  green: { c1: "#1f9d4d", c2: "#fdfdfc" },
};

/** One rendering and the files made from it: [path, width, quality]. */
const sets = {
  shapes: Object.entries(shapes).map(([name, map]) => ({
    name,
    map,
    ...tinted,
    w: 640,
    h: 640,
    files: [
      ["shapes/" + name, 560, 82],
      ["shapes/small/" + name, 168, 84],
    ],
  })),
  areas: Object.entries(areas).flatMap(([name, map]) => [
    {
      name,
      map,
      ...light,
      w: 320,
      h: 320,
      files: [["areas/" + name, 320, 84]],
    },
    {
      name,
      map,
      ...dark,
      w: 320,
      h: 320,
      files: [["areas/" + name + "-dark", 320, 84]],
    },
  ]),
  signals: Object.entries(signals).flatMap(([area, tones]) =>
    tones.flatMap((tone) =>
      [light, dark].map((theme) => ({
        name: `${area}-${tone}`,
        map: areas[area],
        ...theme,
        ...toned[tone],
        w: 320,
        h: 320,
        files: [
          [`areas/${area}-${tone}${theme === dark ? "-dark" : ""}`, 320, 84],
        ],
      })),
    ),
  ),
  desk: Object.entries(desk).map(([name, map]) => ({
    name,
    map,
    ...tinted,
    yaw: 0.2,
    pitch: 0.2,
    zoom: 1.24,
    w: 400,
    h: 400,
    files: [["desk/" + name, 280, 86]],
  })),
  // The Vault keeps the plaster light in both themes.
  items: Object.entries(items).flatMap(([name, map]) =>
    [
      ["-light", light],
      ["", { ...light, shade: dark.shade }],
    ].map(([ending, colors]) => ({
      name,
      map,
      ...colors,
      w: 320,
      h: 320,
      files: [[vault + name + ending, 280, 84]],
    })),
  ),
  scenes: Object.entries(scenes).map(([name, scene]) => ({
    name,
    ...light,
    ...scene,
    q: 2,
    files: [[name, scene.width, 86]],
  })),
  turns: turning.map((name) => ({
    name,
    map: shapes[name],
    ...tinted,
    w: 400,
    h: 400,
    frames: 24,
    cols: 6,
    files: [["turns/" + name, 0, 78]],
  })),
};

const shader = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D prev; uniform vec2 res; uniform int frame; uniform vec3 C1,C2,C3,C4; uniform float yaw,pitch,zoom,cy,spin,shade;
out vec4 o; uint s;
float rnd(){s^=s<<13;s^=s>>17;s^=s<<5;return float(s)*2.3283064365386963e-10;}
#define PI 3.14159265
mat2 rot(float a){float c=cos(a),q=sin(a);return mat2(c,-q,q,c);}
float box(vec3 p,vec3 b,float r){vec3 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;}
float cyl(vec3 p,float R,float h,float r){vec2 d=abs(vec2(length(p.xz),p.y))-vec2(R,h)+r;return min(max(d.x,d.y),0.)+length(max(d,0.))-r;}
float cylz(vec3 p,float R,float h,float r){return cyl(p.xzy,R,h,r);}
float cylx(vec3 p,float R,float h,float r){return cyl(p.yxz,R,h,r);}
float cap(vec3 p,vec3 a,vec3 b,float r){vec3 pa=p-a,ba=b-a;float h=clamp(dot(pa,ba)/dot(ba,ba),0.,1.);return length(pa-ba*h)-r;}
float tor(vec3 p,float R,float r){return length(vec2(length(p.xy)-R,p.z))-r;}
float ext(float d,float z,float h,float r){vec2 w=vec2(d+r,abs(z)-h+r);return min(max(w.x,w.y),0.)+length(max(w,0.))-r;}
float rect(vec2 p,vec2 b,vec4 r){r.xy=(p.x>0.)?r.xy:r.zw;r.x=(p.y>0.)?r.x:r.y;vec2 q=abs(p)-b+r.x;return min(max(q.x,q.y),0.)+length(max(q,0.))-r.x;}
float smax(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return max(a,b)+h*h*k*.25;}
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
vec2 U(vec2 a,vec2 b){return a.x<b.x?a:b;}
HELPERS
vec2 scene(vec3 p){
  p.xz=rot(spin)*p.xz;
  MAP
}
vec2 map(vec3 p){return scene(p);}
vec3 nrm(vec3 p){vec2 e=vec2(1,-1)*.0006;return normalize(e.xyy*map(p+e.xyy).x+e.yyx*map(p+e.yyx).x+e.yxy*map(p+e.yxy).x+e.xxx*map(p+e.xxx).x);}
// Returns distance; material in m (0 floor, <0 miss)
float hit(vec3 ro,vec3 rd,out float m){
  float t=.002;m=-1.;float tf=rd.y<-1e-4?-ro.y/rd.y:1e9;
  for(int i=0;i<110;i++){vec3 p=ro+rd*t;vec2 d=map(p);if(d.x<.0006){m=d.y;break;}t+=d.x*.92;if(t>14.)break;}
  if(m<0.||tf<t){if(tf<1e8){m=0.;return tf;}m=-1.;return 1e9;}
  return t;}
bool occ(vec3 ro,vec3 rd){float t=.006;for(int i=0;i<70;i++){float d=map(ro+rd*t).x;if(d<.0006)return true;t+=max(d,.004);if(t>9.)return false;}return false;}
const vec3 KD=vec3(-.60,.76,.17);
const float KC=.915; const float KL=6.0;
vec3 sky(vec3 d){float u=d.y*.5+.5;vec3 c=mix(vec3(.26,.265,.28),vec3(.66,.67,.69),smoothstep(.35,1.,u));
  float rim=smoothstep(.80,.93,dot(d,normalize(vec3(.95,.32,-.35))));return c+rim*2.2;}
vec3 keyl(vec3 d){return vec3(1.,.985,.96)*KL*smoothstep(KC-.01,KC+.01,dot(d,normalize(KD)));}
void basis(vec3 n,out vec3 a,out vec3 b){float g=n.z>=0.?1.:-1.;float k=-1./(g+n.z);float h=n.x*n.y*k;a=vec3(1.+g*n.x*n.x*k,g*h,-g*n.x);b=vec3(h,g+n.y*n.y*k,-n.y);}
vec3 cone(vec3 n,float c){float z=mix(c,1.,rnd()),r=sqrt(1.-z*z),f=2.*PI*rnd();vec3 a,b;basis(n,a,b);return normalize(a*r*cos(f)+b*r*sin(f)+n*z);}
vec3 cosh_(vec3 n){float r2=rnd(),r=sqrt(r2),f=2.*PI*rnd();vec3 a,b;basis(n,a,b);return normalize(a*r*cos(f)+b*r*sin(f)+n*sqrt(1.-r2));}
vec3 ggx(vec3 n,float al){float u=rnd(),f=2.*PI*rnd();float c=sqrt((1.-u)/(1.+(al*al-1.)*u)),q=sqrt(1.-c*c);vec3 a,b;basis(n,a,b);return normalize(a*q*cos(f)+b*q*sin(f)+n*c);}
void mat(float m,out vec3 al,out float ro){al=C1;ro=.42;if(m>1.5){al=C2;ro=.26;}if(m>2.5){al=C3;ro=.30;}if(m>3.5){al=C4;ro=.30;}}
void main(){
  ivec2 px=ivec2(gl_FragCoord.xy);s=uint(px.x)*1973u+uint(px.y)*9277u+uint(frame)*26699u|1u;for(int i=0;i<4;i++)rnd();
  vec2 uv=(gl_FragCoord.xy+vec2(rnd(),rnd())-.5-.5*res)/res.y*2.;
  vec3 ta=vec3(0,cy,0);vec3 fw=-vec3(sin(yaw)*cos(pitch),sin(pitch),cos(yaw)*cos(pitch));
  vec3 rt=normalize(cross(fw,vec3(0,1,0))),up=cross(rt,fw);vec3 ro=ta-fw*7.;vec3 rd=normalize(fw*7.+(rt*uv.x+up*uv.y)*zoom);
  vec3 L=vec3(0),T=vec3(1);float A=1.;float m;
  float omega=2.*PI*(1.-KC);vec3 kd=normalize(KD);
  float t=hit(ro,rd,m);
  if(m<0.)A=0.;
  else if(m<.5){vec3 p=ro+rd*t;vec3 n=vec3(0,1,0);float ek=KL*omega*kd.y,es=PI*.62;
    float vk=occ(p+n*.004,cone(kd,KC))?0.:1.,vs=occ(p+n*.004,cosh_(n))?0.:1.;
    float sh=1.-(ek*vk+es*vs)/(ek+es);float v=smoothstep(1.,.72,length(uv*vec2(res.y/res.x,1.)));A=sh*shade*v;L=vec3(0);}
  else {
    for(int b=0;b<4;b++){
      if(b>0){t=hit(ro,rd,m);if(m<0.){L+=T*sky(rd);break;}}
      vec3 p=ro+rd*t;vec3 n,al;float rough;
      if(m<.5){n=vec3(0,1,0);al=vec3(.72);rough=1.;}else{n=nrm(p);mat(m,al,rough);}
      if(dot(n,rd)>0.)n=reflect(n,rd);
      float F=.045+.955*pow(1.-max(dot(-rd,n),0.),5.);F*=m<.5?0.:mix(.9,.55,rough);
      vec3 q=p+n*.004;
      if(rnd()<F){vec3 h=ggx(n,rough*rough);rd=reflect(rd,h);if(dot(rd,n)<=0.)break;ro=q;
        float mm;float tt=hit(ro,rd,mm);if(mm<0.){L+=T*(sky(rd)+keyl(rd));break;}continue;}
      vec3 kdir=cone(kd,KC);float nl=dot(n,kdir);
      if(nl>0.&&!occ(q,kdir))L+=T*al*vec3(1.,.985,.96)*KL*omega*nl/PI;
      T*=al;rd=cosh_(n);ro=q;
    }
  }
  L=min(L,vec3(12.));
  vec4 c=vec4(L*A,A);if(frame>0)c+=texelFetch(prev,px,0);o=c;
}`.replace("HELPERS", () => helpers);

/** Runs in the page: adds up the samples in a float texture, then maps the tones. */
const draw = async ({ shader, job }) => {
  const samples = 1200 * (job.q ?? 1);
  const frames = job.frames ?? 1;
  const columns = job.cols ?? 1;
  const { w: width, h: height } = job;
  const sheet = new OffscreenCanvas(
    width * columns,
    height * Math.ceil(frames / columns),
  );
  const target = sheet.getContext("2d");
  const gl = new OffscreenCanvas(width, height).getContext("webgl2");
  gl.getExtension("EXT_color_buffer_float");

  const program = gl.createProgram();
  const attach = (type, source) => {
    const compiled = gl.createShader(type);
    gl.shaderSource(compiled, source);
    gl.compileShader(compiled);
    if (!gl.getShaderParameter(compiled, gl.COMPILE_STATUS))
      throw new Error(job.name + ": " + gl.getShaderInfoLog(compiled));
    gl.attachShader(program, compiled);
  };
  attach(
    gl.VERTEX_SHADER,
    "#version 300 es\nvoid main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(p,0,1);}",
  );
  attach(
    gl.FRAGMENT_SHADER,
    shader.replace("MAP", () => job.map),
  );
  gl.linkProgram(program);
  gl.useProgram(program);

  const uniform = (name) => gl.getUniformLocation(program, name);
  const linear = (color) =>
    [1, 3, 5].map((at) => {
      const value = parseInt(color.slice(at, at + 2), 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
  for (const index of [1, 2, 3, 4])
    gl.uniform3fv(uniform("C" + index), linear(job["c" + index]));
  gl.uniform2f(uniform("res"), width, height);
  for (const [name, fallback] of Object.entries({
    yaw: 0.55,
    pitch: 0.42,
    zoom: 1.5,
    cy: 0.8,
    shade: 0.62,
  }))
    gl.uniform1f(uniform(name), job[name] ?? fallback);

  const buffers = [0, 1].map(() => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      width,
      height,
      0,
      gl.RGBA,
      gl.FLOAT,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0,
    );
    return { texture, frame };
  });
  gl.viewport(0, 0, width, height);

  const tone = (light) => {
    const value = light * 0.8;
    const soft =
      value < 0.62
        ? value
        : 0.62 + 0.38 * (1 - Math.exp(-(value - 0.62) / 0.38));
    return (
      255 *
      (soft <= 0.0031308 ? 12.92 * soft : 1.055 * soft ** (1 / 2.4) - 0.055)
    );
  };
  const total = new Float32Array(width * height * 4);
  for (let turn = 0; turn < frames; turn++) {
    gl.uniform1f(uniform("spin"), (turn / frames) * Math.PI * 2);
    for (let sample = 0; sample < samples; sample++) {
      gl.bindTexture(gl.TEXTURE_2D, buffers[sample % 2].texture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffers[(sample + 1) % 2].frame);
      gl.uniform1i(uniform("frame"), sample);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // A short pause keeps the GPU watchdog away.
      if (sample % 8 === 7) {
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Float32Array(4));
        await new Promise((resolve) => setTimeout(resolve));
      }
    }
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, total);
    const image = new ImageData(width, height);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const from = ((height - 1 - y) * width + x) * 4;
        const to = (y * width + x) * 4;
        const alpha = total[from + 3] / samples;
        if (alpha <= 0) continue;
        for (const channel of [0, 1, 2])
          image.data[to + channel] =
            tone(total[from + channel] / samples / alpha) + Math.random() - 0.5;
        image.data[to + 3] = alpha * 255;
      }
    target.putImageData(
      image,
      (turn % columns) * width,
      Math.floor(turn / columns) * height,
    );
  }
  const blob = await sheet.convertToBlob({ type: "image/webp", quality: 0.98 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192)
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
};

const [set, only] = process.argv.slice(2);
if (set && !sets[set])
  throw new Error("Unknown set. Use " + Object.keys(sets).join(", ") + ".");
const jobs = (set ? sets[set] : Object.values(sets).flat()).filter(
  ({ name }) => !only || name === only,
);
if (!jobs.length) throw new Error("Nothing has this name.");

const folder = await mkdtemp(join(tmpdir(), "forma-art-"));
const browser = await chromium.launch({
  args: [
    "--enable-gpu",
    "--ignore-gpu-blocklist",
    ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
  ],
});
try {
  let next = 0;
  const work = async () => {
    const page = await browser.newPage();
    while (next < jobs.length) {
      const index = next++;
      const { files, ...job } = jobs[index];
      const source = join(folder, index + ".webp");
      const picture = await page.evaluate(draw, { shader, job });
      await writeFile(source, Buffer.from(picture, "base64"));
      for (const [path, width, quality] of files) {
        const target = join(art, path + ".webp");
        await mkdir(dirname(target), { recursive: true });
        await convert("cwebp", [
          "-quiet",
          "-q",
          String(quality),
          "-alpha_q",
          "90",
          "-m",
          "6",
          "-sharp_yuv",
          ...(width ? ["-resize", String(width), "0"] : []),
          source,
          "-o",
          target,
        ]);
        console.log(path);
      }
    }
  };
  await Promise.all([work(), work(), work()]);
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}
