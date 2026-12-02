# Image generation

Use `models.generateImages(model, context, options)` with an `ImageModel`. Chat and image operations can share a provider and model ID, but they have separate model entries. Select the image entry with `getModelOfType("image", provider, id)`.

`ImagesContext.input` contains text and base64 image blocks. Each image declares its MIME type. The model's `input` and `output` fields describe the supported content kinds. Image generation returns one completed result; it does not stream tool calls.

## Provider integration

`createProvider()` accepts an `images` map keyed by image API. Each entry supplies `generateImages`. An image-only provider needs no chat implementation. Register the provider in a `Models` collection to use its authentication and model accessors.

The collection resolves provider credentials, then merges explicit request options. An explicit API key wins. Provider and request environment values are combined. Request header transforms apply before dispatch.

The collection returns error results for missing providers, unconfigured authentication, unsupported image APIs and chat models passed to the image operation. Cancellation returns an aborted result. These results have empty output and an explanatory error message.

The lower-level `generateImages()` compatibility function dispatches through the global API registry. It requires explicit authentication options. An unknown API rejects that call before reaching an adapter. Prefer a `Models` collection for application-owned configuration and credential resolution.

## OpenRouter requests

OpenRouter provides two image APIs. `openrouter-chat-images` posts to `chat/completions` with `stream: false`, structured input blocks and the model's output modalities. Its `image_config` contains `aspect_ratio` and `image_size` when requested. `openrouter-images` posts to `images`. It combines text blocks into a nonempty prompt, sends image blocks as `input_references`, requests `b64_json`, and sends dimensions as `aspect_ratio` and `resolution`. Text input replaces unpaired surrogates with U+FFFD in both adapters.

Catalog entries choose `/images` when the provider advertises that endpoint without chat completions. Entries supporting chat completions use `openrouter-chat-images`. Applications can register either lazy adapter from `@ark/ai/api/openrouter/images.lazy` or `@ark/ai/api/openrouter/chat-images.lazy`.

The adapter captures request options before dispatch. Model headers and request headers override default identity headers. A `null` request header removes an earlier value.

`onPayload` can replace the request body. `onResponse` receives the response status and headers before the body is read and completes before the adapter returns. Request timeouts and cancellation apply to transport calls. A custom fetch must honor its signal. Image requests default to zero retries because completed images can be billed; set `maxRetries` explicitly to enable retries.

## Results and usage

A missing OpenRouter choice, provider error or unsuccessful finish reason returns an error result. A native finish reason is included when it adds information. Empty output from a successful choice is allowed.

`AssistantImages` identifies the API, provider and model. It includes a timestamp, `output` and a `stopReason` of `stop`, `error` or `aborted`. Successful output may contain text and base64 images. `responseId` and `usage` are included when returned by the service.

Chat image responses accept embedded `data:<mime>;base64,<data>` image URLs. They skip remote URLs, malformed data URLs and non-array image collections while retaining text. The Images API requires nonempty inline data. It accepts a data URL in `b64_json`, or base64 accompanied by `media_type`. A missing media type returns an error instead of guessing the format.

Usage separates ordinary input, output, cache reads and cache writes. Reported cached tokens include cache writes when that field is positive, so the adapter subtracts writes before recording reads. Input excludes both cache categories and never becomes negative. Optional `reasoning` and `imageOutput` counts are subsets of output and are not added to total tokens again.

`cost.output` prices text and reasoning output. When `cost.imageOutput` is set, the reported image-token subset uses that rate. If the provider omits the subset, all output uses the image rate. A reported subset is capped at total output for pricing. Without a separate image rate, all output uses the ordinary rate. Context tiers still apply to the other token rates.

OpenRouter image catalogs read `image_output` separately from `completion`. Valid provider billing overrides the estimated total and sets `totalFromProvider`; category costs remain catalog estimates. Native image and decision responses can supply a billing total without token counts.

Adapter loading and uncaught adapter failures also return an error result. Applications should inspect the result's status before reading output. Live service access, model permissions and billing remain provider concerns.

## Native image requests

Import `arkImageApi` from `@ark/ai/api/ark/image.lazy` and put it in a provider's `images` map under `ark-image`. This adapter posts `{ model, context: { input }, options? }` to `<baseUrl>/image`. It sends input blocks directly. Options can include `aspectRatio`, `size`, `sessionId` and `metadata`.

A successful JSON response contains `output`, with optional `usage` and `responseId`. Output must contain text blocks or nonempty base64 image blocks with a MIME type. Invalid output returns an error with an empty output array. Input images require image input in the model's capabilities. Request hooks, bearer authentication, timeouts, cancellation and retries use the shared JSON request transport.
