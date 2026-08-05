(() => {
  "use strict";

  gsap.registerPlugin(ScrollTrigger);

  ScrollTrigger.config({
    ignoreMobileResize: true
  });

  const parseFrameList = (text) => {
    return text
      .split(/[;,\n\r]+/)
      .map((url) => url.replace(/['"]/g, "").trim())
      .filter(Boolean)
      .sort((a, b) => {
        const numberA = Number(
          a.match(/frame[_-](\d+)\.avif(?:\?.*)?$/i)?.[1] ?? 0
        );

        const numberB = Number(
          b.match(/frame[_-](\d+)\.avif(?:\?.*)?$/i)?.[1] ?? 0
        );

        return numberA - numberB;
      });
  };

  window.initImageSequence = async ({
    wrap,
    canvas,
    deskLow,
    mobLow = null,
    label = "sequence",
    start = "top top",
    end = "bottom bottom"
  }) => {
    const tag = `[${label}]`;

    const triggerElement = document.querySelector(wrap);
    const imageContainer = document.querySelector(canvas);

    if (!triggerElement || !imageContainer) {
      console.warn(
        `${tag} Trigger or image container not found.`
      );
      return;
    }

    const sequenceImages =
      imageContainer.querySelectorAll(
        "img[initial-frame='true']"
      );

    if (!sequenceImages.length) {
      console.warn(
        `${tag} No initial-frame images found.`
      );
      return;
    }

    const isMobile = window.matchMedia(
      "(max-width: 767px)"
    ).matches;

    const txtUrl =
      isMobile && mobLow
        ? mobLow
        : deskLow;

    let frameUrls = [];

    try {
      const response = await fetch(txtUrl, {
        cache: "force-cache"
      });

      if (!response.ok) {
        throw new Error(
          `TXT request failed: ${response.status}`
        );
      }

      frameUrls = parseFrameList(
        await response.text()
      );
    } catch (error) {
      console.error(
        `${tag} TXT fetch failed:`,
        error
      );
      return;
    }

    if (!frameUrls.length) {
      console.error(
        `${tag} No valid frame URLs found.`
      );
      return;
    }

    const frameCount = frameUrls.length;

    window.dispatchEvent(
      new CustomEvent("seq:init", {
        detail: {
          label,
          frameCount
        }
      })
    );

    class ImageSequence {
      constructor() {
        this.frameCount = frameCount;
        this.initialBurst = Math.min(
          120,
          this.frameCount
        );

        this.concurrency = 6;
        this.preloadRadius = 5;

        this.frames = new Array(
          this.frameCount
        );

        this.loadingPromises = new Array(
          this.frameCount
        );

        this.currentFrame = 0;
        this.targetFrame = 0;
        this.rafId = null;

        this.init();
      }

      loadFrame(index, priority = "auto") {
        if (
          index < 0 ||
          index >= this.frameCount
        ) {
          return Promise.resolve(null);
        }

        if (this.frames[index]) {
          return Promise.resolve(
            this.frames[index]
          );
        }

        if (this.loadingPromises[index]) {
          return this.loadingPromises[index];
        }

        this.loadingPromises[index] =
          new Promise((resolve) => {
            const image = new Image();

            image.decoding = "async";

            if ("fetchPriority" in image) {
              image.fetchPriority = priority;
            }

            image.onload = async () => {
              try {
                await image.decode();
              } catch (error) {}

              this.frames[index] = image;

              if (index === this.targetFrame) {
                this.requestFrame(index);
              }

              resolve(image);
            };

            image.onerror = () => {
              console.warn(
                `${tag} Frame ${index} failed:`,
                frameUrls[index]
              );

              resolve(null);
            };

            image.src = frameUrls[index];
          });

        return this.loadingPromises[index];
      }

      async loadQueue(
        queue,
        concurrency = this.concurrency
      ) {
        let queueIndex = 0;

        const worker = async () => {
          while (queueIndex < queue.length) {
            const frameIndex =
              queue[queueIndex++];

            await this.loadFrame(
              frameIndex,
              frameIndex < this.initialBurst
                ? "high"
                : "auto"
            );
          }
        };

        await Promise.all(
          Array.from(
            { length: concurrency },
            () => worker()
          )
        );
      }

      createDistributedQueue(excluded) {
        const queue = [];
        const used = new Set(excluded);

        const add = (index) => {
          if (
            index < 0 ||
            index >= this.frameCount ||
            used.has(index)
          ) {
            return;
          }

          used.add(index);
          queue.push(index);
        };

        const divide = (left, right) => {
          if (left > right) return;

          const middle = Math.floor(
            (left + right) / 2
          );

          add(middle);

          divide(
            left,
            middle - 1
          );

          divide(
            middle + 1,
            right
          );
        };

        add(0);
        add(this.frameCount - 1);

        divide(
          1,
          this.frameCount - 2
        );

        return queue;
      }

      applyFrame(index) {
        const frame = this.frames[index];

        if (!frame) return false;

        const source =
          frame.currentSrc || frame.src;

        sequenceImages.forEach((image) => {
          if (image.src !== source) {
            image.srcset = "";
            image.src = source;
          }
        });

        this.currentFrame = index;

        window.dispatchEvent(
          new CustomEvent("seq:frame", {
            detail: {
              label,
              frame: index,
              progress:
                index /
                Math.max(
                  1,
                  this.frameCount - 1
                )
            }
          })
        );

        return true;
      }

      findNearestLoaded(target) {
        if (this.frames[target]) {
          return target;
        }

        for (
          let distance = 1;
          distance < this.frameCount;
          distance++
        ) {
          const next = target + distance;
          const previous = target - distance;

          if (
            next < this.frameCount &&
            this.frames[next]
          ) {
            return next;
          }

          if (
            previous >= 0 &&
            this.frames[previous]
          ) {
            return previous;
          }
        }

        return this.currentFrame;
      }

      requestFrame(index) {
        this.targetFrame = Math.max(
          0,
          Math.min(
            this.frameCount - 1,
            index
          )
        );

        if (this.rafId !== null) return;

        this.rafId =
          requestAnimationFrame(() => {
            this.rafId = null;

            if (
              this.applyFrame(
                this.targetFrame
              )
            ) {
              return;
            }

            const nearest =
              this.findNearestLoaded(
                this.targetFrame
              );

            this.applyFrame(nearest);
          });
      }

      prioritizeAround(center) {
        this.loadFrame(center, "high");

        for (
          let distance = 1;
          distance <= this.preloadRadius;
          distance++
        ) {
          this.loadFrame(
            center - distance,
            distance <= 2
              ? "high"
              : "auto"
          );

          this.loadFrame(
            center + distance,
            distance <= 2
              ? "high"
              : "auto"
          );
        }
      }

      async preload() {
        const firstFrame = await this.loadFrame(
          0,
          "high"
        );

        if (firstFrame) {
          this.applyFrame(0);
        }

        const initialQueue = [];

        for (
          let index = 1;
          index < this.initialBurst;
          index++
        ) {
          initialQueue.push(index);
        }

        await this.loadQueue(
          initialQueue,
          this.concurrency
        );

        window.dispatchEvent(
          new CustomEvent("seq:ready", {
            detail: {
              label,
              frameCount: this.frameCount
            }
          })
        );

        const excluded = Array.from(
          {
            length: this.initialBurst
          },
          (_, index) => index
        );

        const remainingQueue =
          this.createDistributedQueue(
            excluded
          );

        await this.loadQueue(
          remainingQueue,
          this.concurrency
        );

        console.log(
          `${tag} All ${this.frameCount} frames loaded.`
        );

        this.requestFrame(
          this.targetFrame
        );
      }

      init() {
        ScrollTrigger.create({
          trigger: triggerElement,
          start,
          end,
          scrub: true,
          invalidateOnRefresh: true,

          onUpdate: (self) => {
            const frameIndex = Math.floor(
              self.progress *
                (this.frameCount - 1)
            );

            this.targetFrame = frameIndex;

            this.prioritizeAround(
              frameIndex
            );

            this.requestFrame(
              frameIndex
            );
          }
        });

        this.preload();
      }
    }

    return new ImageSequence();
  };
})();
</script>

<script>
const boot = () => {
  window.initImageSequence({
    wrap: "[hero-wrap]",
    canvas: ".hero_canvas",

    deskLow:
      "https://cdn.prod.website-files.com/6a66e006289adff31f2db49a/6a72e98529b8c538ef0e853d_927179aecbd8d28c50d836273c06eaa4_desktop-frames-cleaned.txt",

    mobLow:
      "https://cdn.prod.website-files.com/6a66e006289adff31f2db49a/6a72e98529b8c538ef0e853d_927179aecbd8d28c50d836273c06eaa4_desktop-frames-cleaned.txt",

    label: "hero-seq",
    start: "top top",
    end: "bottom bottom"
  });
};

if (window.Webflow?.push) {
  window.Webflow.push(boot);
} else if (
  document.readyState === "loading"
) {
  document.addEventListener(
    "DOMContentLoaded",
    boot,
    { once: true }
  );
} else {
  boot();
}
