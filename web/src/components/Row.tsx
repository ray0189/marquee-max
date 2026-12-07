import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

export function Row({ title, children, more }: { title: string; children: ReactNode; more?: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const scroll = (dir: -1 | 1) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.85, behavior: "smooth" });
  // Hide an arrow when there's nothing more that way (the start, the end, or a row that fits on screen).
  const [edge, setEdge] = useState({ start: true, end: true });
  const update = useCallback(() => {
    const el = ref.current;
    if (el) setEdge({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth > el.scrollWidth - 8 });
  }, []);
  useEffect(() => {
    update();
    const el = ref.current;
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(update) : null;
    if (ro && el) {
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    window.addEventListener("resize", update);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [update, children]);
  return (
    <section className="group/row row-cv row-reveal relative">
      <div className="mb-2.5 flex items-center justify-between px-5 md:px-10">
        <h2 className="text-lg font-bold tracking-tight md:text-[22px]">{title}</h2>
        {more && (
          <Link to={more} className="flex items-center gap-0.5 text-sm font-semibold text-bone-mute transition hover:text-bone">
            See all <ChevronRight size={16} />
          </Link>
        )}
      </div>
      <div className="relative">
        <div ref={ref} onScroll={update} className="no-scrollbar snap-row flex gap-3 overflow-x-auto scroll-smooth px-5 pb-3 pt-1 md:gap-4 md:px-10">
          {children}
        </div>
        {!edge.start && <button aria-label="Scroll left" onClick={() => scroll(-1)} className="absolute left-3 top-[40%] hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 opacity-0 transition hover:bg-black group-hover/row:opacity-100 md:flex">
          <ChevronLeft size={22} />
        </button>}
        {!edge.end && <button aria-label="Scroll right" onClick={() => scroll(1)} className="absolute right-3 top-[40%] hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 opacity-0 transition hover:bg-black group-hover/row:opacity-100 md:flex">
          <ChevronRight size={22} />
        </button>}
      </div>
    </section>
  );
}
