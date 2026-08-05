(() => {
  "use strict";

  if (
    typeof window.gsap === "undefined" ||
    typeof window.ScrollTrigger === "undefined"
  ) {
    console.error(
      "[img-seq] GSAP or ScrollTrigger is not loaded."
    );
    return;
  }

  gsap.registerPlugin(ScrollTrigger);

  ScrollTrigger.config({
    ignoreMobileResize: true
  });

  const parseFrameList = (text) => {
    return text
      .split(/[;,\n\r]+/)
      .map((url) =>
        url
          .replace(/['"]/g, "")
          .trim()
      )
      .filter((url) =>
        /^https?:\/\//i.test(url)
      )
      .sort((urlA, urlB) => {
        const matchA = urlA.match(
          /frame[_-](\d+)\.avif(?:\?.*)?$/i
        );

        const matchB = urlB.match(
          /frame[_-](\d+)\.avif(?:\?.*)?$/i
        );

        const numberA = matchA
          ? Number(matchA[1])
          : Number.MAX_SAFE_INTEGER;

        const numberB = matchB
          ? Number(matchB[1])
          : Number.MAX_SAFE_INTEGER;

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
    end = "bottom bottom",
    initialBurst = 120,
    concurrency = 6,
    preloadRadius = 5
  }) => {
    const tag = `[${label}]`;

    const triggerElement =
      document.querySelector(wrap);

    const imageContainer =
      document.querySelector(canvas);

    if (!triggerElement || !imageContainer) {
      console.warn(
        `${tag} Trigger "${wrap}" or container "${canvas}" was not found.`
      );
      return null;
    }

    const layerA =
      imageContainer.querySelector(
        'img[sequence-layer="a"]'
      );

    const layerB =
      imageContainer.querySelector(
        'img[sequence-layer="b"]'
      );

    if (!layerA || !layerB) {
      console.warn(
        `${tag} Two sequence layers were not found. Add sequence-layer="a" and sequence-layer="b".`
      );
      return null;
    }

    layerA.dataset.active = "true";
    layerB.dataset.active = "false";

    const isMobile = window.matchMedia(
      "(max-width: 767px)"
    ).matches;

    const txtUrl =
      isMobile && mobLow
        ? mobLow
        : deskLow;

    if (!txtUrl) {
      console.error(
        `${tag} No TXT URL was provided.`
      );
      return null;
    }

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
      return null;
    }

    if (!frameUrls.length) {
      console.error(
        `${tag} No valid frame URLs were found.`
      );
      return null;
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
          initialBurst,
          this.frameCount
        );

        this.concurrency = Math.max(
          1,
          concurrency
        );

        this.preloadRadius = Math.max(
          1,
          preloadRadius
        );

        this.frames = new Array(
          this.frameCount
        );

        this.loadingPromises = new Array(
          this.frameCount
        );

        this.currentFrame = 0;
        this.targetFrame = 0;
        this.loadedFrames = 0;

        this.rafId = null;
        this.swapToken = 0;
        this.scrollTrigger = null;
        this.resizeTimer = null;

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
              } catch (error) {
                // The frame can normally still be used.
              }

              this.frames[index] = image;
              this.loadedFrames += 1;

              window.dispatchEvent(
                new CustomEvent("seq:loading", {
                  detail: {
                    label,
                    loaded: this.loadedFrames,
                    total: this.frameCount,
                    progress:
                      this.loadedFrames /
                      this.frameCount
                  }
                })
              );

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
        queueConcurrency = this.concurrency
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

        const workerCount = Math.min(
          queueConcurrency,
          Math.max(1, queue.length)
        );

        await Promise.all(
          Array.from(
            { length: workerCount },
            () => worker()
          )
        );
      }

      createDistributedQueue(excluded = []) {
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
          divide(left, middle - 1);
          divide(middle + 1, right);
        };

        add(0);
        add(this.frameCount - 1);

        divide(
          1,
          this.frameCount - 2
        );

        return queue;
      }

      getActiveLayer() {
        return layerA.dataset.active === "true"
          ? layerA
          : layerB;
      }

      getInactiveLayer() {
        return layerA.dataset.active === "true"
          ? layerB
          : layerA;
      }

      revealLayer(nextLayer, activeLayer) {
        nextLayer.style.visibility = "visible";
        nextLayer.style.opacity = "1";
        nextLayer.style.zIndex = "2";
        nextLayer.dataset.active = "true";

        activeLayer.style.opacity = "0";
        activeLayer.style.zIndex = "1";
        activeLayer.dataset.active = "false";

        window.setTimeout(() => {
          if (
            activeLayer.dataset.active !== "true"
          ) {
            activeLayer.style.visibility =
              "hidden";
          }
        }, 40);
      }

      applyFrame(index) {
        const frame = this.frames[index];

        if (!frame) return false;

        const source =
          frame.currentSrc || frame.src;

        const activeLayer =
          this.getActiveLayer();

        const nextLayer =
          this.getInactiveLayer();

        if (
          activeLayer.currentSrc === source ||
          activeLayer.src === source
        ) {
          this.currentFrame = index;
          return true;
        }

        const token = ++this.swapToken;

        nextLayer.onload = null;
        nextLayer.onerror = null;

        nextLayer.srcset = "";
        nextLayer.src = source;

        const reveal = () => {
          if (token !== this.swapToken) {
            return;
          }

          this.revealLayer(
            nextLayer,
            activeLayer
          );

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
        };

        if (
          nextLayer.complete &&
          nextLayer.naturalWidth > 0
        ) {
          requestAnimationFrame(reveal);
        } else {
          nextLayer.onload = () => {
            requestAnimationFrame(reveal);
          };

          nextLayer.onerror = () => {
            console.warn(
              `${tag} Visible layer failed for frame ${index}.`
            );
          };
        }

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
          const previous =
            target - distance;

          const next =
            target + distance;

          if (
            previous >= 0 &&
            this.frames[previous]
          ) {
            return previous;
          }

          if (
            next < this.frameCount &&
            this.frames[next]
          ) {
            return next;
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

        if (this.rafId !== null) {
          return;
        }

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

      prioritizeAround(centerFrame) {
        this.loadFrame(
          centerFrame,
          "high"
        );

        for (
          let distance = 1;
          distance <= this.preloadRadius;
          distance++
        ) {
          const previous =
            centerFrame - distance;

          const next =
            centerFrame + distance;

          if (previous >= 0) {
            this.loadFrame(
              previous,
              distance <= 2
                ? "high"
                : "auto"
            );
          }

          if (next < this.frameCount) {
            this.loadFrame(
              next,
              distance <= 2
                ? "high"
                : "auto"
            );
          }
        }
      }

      async preload() {
        const firstFrame =
          await this.loadFrame(0, "high");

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
        this.scrollTrigger =
          ScrollTrigger.create({
            trigger: triggerElement,
            start,
            end,
            scrub: true,
            invalidateOnRefresh: true,

            onUpdate: (self) => {
              const frameIndex =
                Math.floor(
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

        window.addEventListener(
          "resize",
          () => {
            window.clearTimeout(
              this.resizeTimer
            );

            this.resizeTimer =
              window.setTimeout(() => {
                ScrollTrigger.refresh();

                this.requestFrame(
                  this.currentFrame
                );
              }, 150);
          },
          { passive: true }
        );

        this.preload();
      }
    }

    return new ImageSequence();
  };
})();
