"use client";

import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api,type Floor,type LayoutDoc,type PlacePreview,type PlaceSketch } from "@/lib/api";
import { useProgress } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { loadPropCatalog } from "@/lib/propCatalog";
import { roomDisplay } from "@/lib/roomLighting";
import { issuedPaint } from "@/lib/watercolorMaterial";
import { assemble } from "../archviz/connect-levels";
import LayoutScene from "../event/LayoutScene";
import type { Choice } from "./conversation";
import { captureFurniture, waitingForModels, type IssuedFurniture } from "./issuedFurniture";

type ImageReady=(url:string)=>void;
type FurnitureReady=(value:IssuedFurniture|Error)=>void;
type Callbacks={onImage?:ImageReady;onFurniture?:FurnitureReady};
type Props=Callbacks & {choice:Choice;index:number;ceiling:boolean};
const noop=()=>{};

// Mounted inside the same Suspense boundary as the whitebox. Wait for the
// catalog and any lazily loaded props before reading the final frame once.
function Capture({send,onFurniture,filter,floor,doc}:{send:ImageReady;onFurniture?:FurnitureReady;filter?:string;floor:Floor;doc:LayoutDoc}) {
  const {gl,scene,camera,size}=useThree();
  const loading=useProgress(state=>state.active);
  const done=useRef(false);
  const latest=useRef({send,onFurniture});
  useEffect(()=>{latest.current={send,onFurniture};},[send,onFurniture]);
  useEffect(()=>{
    if(loading || done.current || !size.width || !size.height)return;
    let frame=0, disposed=false;
    function capture(){
      if(disposed || done.current)return;
      // A cached/suspended loader can briefly show a generic placeholder
      // even after the global loading manager has finished.
      if(latest.current.onFurniture && waitingForModels(scene)){
        frame=requestAnimationFrame(capture);
        return;
      }
      done.current=true;
      let url="";
      try {
        // Render and read synchronously to avoid preserving every drawing buffer.
        gl.render(scene,camera);
        let canvas=gl.domElement;
        if(filter){
          const copy=document.createElement("canvas");
          copy.width=canvas.width;copy.height=canvas.height;
          const ctx=copy.getContext("2d");
          if(ctx){
            ctx.filter=filter;
            ctx.drawImage(canvas,0,0);
            canvas=copy;
          }
        }
        url=canvas.toDataURL("image/jpeg",.93);
      }catch{
        // A lost context or a blocked canvas must not block the rest of a report.
      }
      if(latest.current.onFurniture){
        let value:IssuedFurniture|Error;
        try{value=captureFurniture(scene,floor,doc,issuedPaint);}
        catch(e){value=e instanceof Error?e:Error("가구 모델을 보관하지 못했어요.");}
        latest.current.onFurniture(value);
      }
      latest.current.send(url);
    }
    void loadPropCatalog().then(()=>{
      if(!disposed)frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(capture);});
    });
    return ()=>{disposed=true;cancelAnimationFrame(frame);};
  },[gl,scene,camera,size.width,size.height,filter,loading,floor,doc]);
  return null;
}

function Unavailable({onImage,onFurniture}:Callbacks){
  const sent=useRef(false);
  useEffect(()=>{
    if(!sent.current && onImage){
      sent.current=true;
      onFurniture?.(Error("이 층의 3D 공간을 불러오지 못했어요. 다시 시도해 주세요."));
      onImage("");
    }
  },[onImage,onFurniture]);
  return <div role="status" style={{height:"100%",display:"grid",placeItems:"center",padding:16,textAlign:"center"}}>
    이 배치안에서 해당 층의 3D 화면을 불러올 수 없어요.
  </div>;
}

class SceneBoundary extends Component<Callbacks & {children:ReactNode}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<Unavailable onImage={this.props.onImage} onFurniture={this.props.onFurniture}/>:this.props.children;}
}

export default function DesignScene({choice,index,ceiling,onImage,onFurniture}:Props) {
  const {model,links}=choice;
  const upper=links?.levels[index-1];
  const missing=upper && !upper.preview ? upper.sketch : undefined;
  const [loaded,setLoaded]=useState<{sketch:PlaceSketch;value?:PlacePreview}>();
  useEffect(()=>{
    if(!missing)return;
    let live=true;
    api.previewPlace(missing).then(value=>{if(live)setLoaded({sketch:missing,value});})
      .catch(()=>{if(live)setLoaded({sketch:missing});});
    return ()=>{live=false;};
  },[missing]);
  const preview=index===0?model:upper?.preview??(loaded?.sketch===missing?loaded?.value:undefined);
  const building=useMemo(()=>links && assemble(model,links).building,[model,links]);
  const level=building?.levels[index];
  const key=choice.draft.id+"/"+index;
  if(missing && loaded?.sketch!==missing)return <p role="status">{index+1}층을 불러오는 중…</p>;
  if(!preview?.glb_url || !preview.floor.spaces.length)return <Unavailable key={key} onImage={onImage} onFurniture={onFurniture}/>;
  const floor=level?.floor??preview.floor;
  const doc=level?.doc??preview.doc;
  const capture=onImage && <Capture key={String(ceiling)} send={onImage} onFurniture={onFurniture}
    floor={floor} doc={doc} filter={roomDisplay(doc.appearance)?.filter}/>;
  return <SceneBoundary key={key} onImage={onImage} onFurniture={onFurniture}>
    <div role="img" aria-label={choice.title+" · "+(level?.name??floor.name)+" 3D 미리보기"}
      style={{position:"absolute",inset:0,pointerEvents:"none"}}>
      <LayoutScene still={{capture,archive:!!onFurniture}} floor={floor} glbUrl={preview.glb_url} doc={doc} report={preview.report}
        connectedLevel={building && level?{building,index}:undefined}
        selectedId={null} selectedZoneId={null} placing={null} drawingZone={false} view="render"
        locked autoDecor showCeiling={ceiling} showLabels={false} showZones={false} showNarrow={false}
        onSelect={noop} onMove={noop} onPlace={noop} onDrawZone={noop}/>
    </div>
  </SceneBoundary>;
}
