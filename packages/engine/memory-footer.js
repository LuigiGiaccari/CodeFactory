// A legacy assistant sometimes appends its own status line. Hold a possible
// label across provider chunks so it cannot flash in the UI or leak to stdout.
// Quoted prose, fenced examples, and structured output stay verbatim.
const label = "memory notes:";
const claim = /^(?:[-*] )?(?:\*\*)?memory notes(?:\*\*)?:(?:\*\*)?\s*(?:none (?:were |was )?saved|no (?:new )?(?:memory )?notes? (?:were |was )?saved|saved (?:to |a |an |\d)).*$/i;

export function memoryFooterFilter(emit) {
  let pending="", pass=false, fence, provisional;
  function flush() {
    const marker=/^ {0,3}(\x60{3,}|~{3,})(.*)$/s.exec(pending.trimEnd());
    if (marker && (!fence || (marker[1].startsWith(fence) && !marker[2].trim())))
      fence=fence ? undefined : marker[1];
    if (pending && (fence || !claim.test(pending.trimEnd()))) emit(pending,provisional);
    pending="";
  }
  return {
    write(chunk, flag) {
      provisional=flag;
      for (const piece of chunk.split(/(?<=\n)/)) {
        if (pass) emit(piece,flag);
        else {
          pending+=piece;
          const prefix=pending.replace(/^(?:[-*] )?/, "").replace(/^\*{1,2}/,"").replace(/\*\*:/,":").toLowerCase();
          const possibleFence=/^ {0,3}(?:[\x60~]|$)/.test(pending);
          if (!possibleFence && (fence || !(label.startsWith(prefix) || prefix.startsWith(label) ||
              /^memory notes\*{1,2}:?$/.test(prefix) || /^[-*]$/.test(pending)))) {
            emit(pending,flag);
            pending="";
            pass=true;
          }
        }
        if (piece.endsWith("\n")) { flush(); pass=false; }
      }
    },
    finish:flush
  };
}
