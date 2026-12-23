import { Download, Send } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isIOS } from "./ClipActions";
import { Sheet } from "./Sheet";

const BUTTON = "flex h-13 flex-1 touch-manipulation items-center justify-center gap-2 rounded-full text-[17px] font-extrabold whitespace-nowrap transition-[scale,background-color] duration-150 active:scale-[0.97]";
const PRIMARY = `${BUTTON} bg-white text-ink hover:bg-nevoa`;
const SECONDARY = `${BUTTON} bg-white/10 text-white hover:bg-white/20`;

/** Mostra a foto do lance, pra enviar ou salvar. No iPhone os dois ficam no mesmo menu ("Salvar imagem"). */
export function PhotoSheet({ photo, name, title, onUsed, onClose }: { photo: Blob; name: string; title: string; onUsed: () => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const file = useMemo(() => new File([photo], name, { type: "image/jpeg" }), [photo, name]);
  const [url, setUrl] = useState("");
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  useEffect(() => dialog.current?.showModal(), []);

  const canSend = typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });
  async function send() {
    try {
      await navigator.share({ files: [file], title });
      onUsed();
      dialog.current?.close();
    } catch (err) {
      if ((err as DOMException)?.name !== "AbortError") setFailed(true);
    }
  }

  return (
    <Sheet ref={dialog} label="Foto do lance" onClose={onClose}>
      <h2 className="text-2xl leading-tight font-extrabold">Foto do lance</h2>
      {url && <img src={url} alt="Quadro do replay que vai na foto" className="mx-auto mt-4 max-h-[50dvh] rounded-2xl" />}
      <div className="mt-5 flex gap-2">
        {canSend && (
          <button type="button" onClick={() => void send()} className={PRIMARY}>
            <Send className="size-5 shrink-0" /> {isIOS() ? "Enviar ou salvar" : "Enviar"}
          </button>
        )}
        {!(canSend && isIOS()) && url && (
          <a href={url} download={name} onClick={onUsed} className={canSend ? SECONDARY : PRIMARY}>
            <Download className="size-5 shrink-0" /> Salvar
          </a>
        )}
      </div>
      {canSend && isIOS() && <p className="mt-3 text-center text-sm text-zinc-300">Pra guardar, toque em “Salvar imagem” no menu.</p>}
      {failed && (
        <p role="status" className="mt-3 text-center text-sm text-zinc-300">
          Não deu pra abrir o menu. Segure o dedo na foto pra salvar.
        </p>
      )}
    </Sheet>
  );
}
