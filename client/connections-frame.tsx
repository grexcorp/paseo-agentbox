import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { HtmlFrame, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import type { Curve } from "./connections-place";
import { useReduceMotion } from "./soft";

/*
 * The curves of the Connections page and the lines of the Resources screen, the one place the plugin draws with SVG and uses Paseo's `HtmlFrame` (N12). The
 * frame is a picture and nothing else: transparent, behind the cards, never pressed, never read out, with no address it
 * may reach (`csp` is not given). It is handed only numbers and colours (`Curve`), so no name of a project or a service
 * gets into it. Without it the page says the same: every curve ends at a row that says what it is.
 */

/**
 * The page in the frame. It draws each picture it is sent, whole, so another thing or width needs no new page; it
 * reckons nothing, so what is drawn is what `client/connections-place.ts` worked out. A curve with a stream is a faint
 * line as wide as that with dots on it, which move at its speed: from one picture to the next they go on from where they
 * are, and come to the new speed little by little. Told to hold `still`, they stand.
 */
const FRAME_PAGE = `<style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent}
svg{display:block;width:100%;height:100%}
</style><svg id="s" aria-hidden="true" focusable="false"></svg><script>
const NS="http://www.w3.org/2000/svg",svg=document.getElementById("s");
const add=(tag,set)=>{const e=document.createElementNS(NS,tag);for(const k in set)e.setAttribute(k,set[k]);svg.append(e);return e};
const APART=26,flows=[];
let dots=[],before=0,waits=false;
const put=()=>dots.forEach((e,i)=>e.setAttribute("stroke-dashoffset",-flows[i].at));
const go=()=>{if(!waits&&flows.some((f)=>f.to||f.speed)){waits=true;requestAnimationFrame(move)}};
const move=(now)=>{
  const passed=Math.min(100,Math.max(0,now-before))/1e3;
  before=now;waits=false;
  for(const f of flows){
    f.speed+=(f.to-f.speed)*Math.min(1,passed*3);
    if(Math.abs(f.to-f.speed)<.5)f.speed=f.to;
    f.at=(f.at+f.speed*passed)%APART;
  }
  put();go();
};
addEventListener("message",({data})=>{
  if(!data||!Array.isArray(data.curves))return;
  svg.replaceChildren();
  dots=[];
  for(const {line,color,arrow,dot,stream} of data.curves){
    const d="M"+line.slice(0,2)+"C"+line.slice(2,8)+"L"+line.slice(8);
    if(stream){
      const [width,speed]=stream;
      add("path",{d,fill:"none",stroke:color,"stroke-width":width,"stroke-opacity":.28});
      const i=dots.push(add("path",{d,fill:"none",stroke:color,"stroke-width":Math.max(3,Math.min(5,width)),"stroke-linecap":"round","stroke-dasharray":"0 "+APART}))-1;
      const f=flows[i]=flows[i]||{at:0,speed:0};
      f.to=data.still?0:speed;
      if(data.still)f.speed=0;
    }else add("path",{d,fill:"none",stroke:color,"stroke-width":2.25});
    if(arrow)add("path",{d:"M"+arrow.slice(0,2)+"L"+arrow.slice(2)+"z",fill:color});
    if(dot)add("circle",{cx:dot[0],cy:dot[1],r:4,fill:color});
  }
  flows.length=dots.length;
  put();go();
});
</script>`;

/** Paseo's frame; an app without it (it came with the plugin API's `HtmlFrame`) gets no curves. */
const Frame = HtmlFrame as typeof HtmlFrame | undefined;

/** On the web a view is an element of the page. */
type DomView = View & { setAttribute?(name: string, value: string): void };

/** On the web nothing in the view can take the focus: a browser stops at a frame with the Tab key, also at a hidden one. */
const inert = (view: DomView | null) => view?.setAttribute?.("inert", "");

export function CurvesFrame({ curves }: { curves: readonly Curve[] }) {
  const frame = useRef<HtmlFrameHandle>(null);
  // Counted, not only noted: a frame that loads again is empty again.
  const [loads, setLoads] = useState(0);
  const [failed, setFailed] = useState(false);
  // Under Reduce Motion nothing in it moves (L11).
  const still = useReduceMotion();
  useEffect(() => {
    if (loads > 0) frame.current?.postMessage({ curves, still });
  }, [loads, curves, still]);
  if (Frame === undefined || failed) return null;
  return (
    <View
      ref={inert}
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, pointerEvents: "none" }}
    >
      <Frame
        ref={frame}
        html={FRAME_PAGE}
        fill
        scrollEnabled={false}
        onLoad={() => setLoads((n) => n + 1)}
        onError={({ type }) => (type === "load" || type === "script" ? setFailed(true) : undefined)}
      />
    </View>
  );
}
