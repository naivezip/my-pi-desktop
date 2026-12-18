import { Image, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { ImageContent } from "../../rpc/types";

export interface PendingImageAttachment extends ImageContent {
  id: string;
  fileName?: string;
}

export interface ImageAttachmentBarProps {
  images: readonly PendingImageAttachment[];
  disabled?: boolean;
  onRemoveImage: (index: number) => void;
}

/**
 * Thumbnail strip displaying pending image attachments above the composer with per-item remove actions.
 */
export function ImageAttachmentBar(props: ImageAttachmentBarProps) {
  return (
    <If when={props.images.length > 0}>
      <View
        testID="image-attachment-bar"
        class="flex-row flex-wrap items-center gap-2 pb-1"
      >
        <Each of={props.images} key={(img) => img.id}>
          {(img, index) => (
            <View
              testID={`attached-image-card-${index()}`}
              class="flex-row items-center gap-2 rounded-lg border border-border bg-background px-2 py-1.5"
            >
              <Image
                testID={`attached-image-thumb-${index()}`}
                src={`data:${img().mimeType};base64,${img().data}`}
                style={{ width: 40, height: 40, objectFit: "cover" }}
                class="rounded border border-border bg-muted"
              />
              <View class="max-w-[140px] gap-0.5">
                <Text
                  class="text-foreground font-medium"
                  style={{ fontSize: 11, numberOfLines: 1 }}
                >
                  {() => img().fileName ?? `Image ${index() + 1}`}
                </Text>
                <Text class="text-muted-foreground" style={{ fontSize: 10 }}>
                  {() => img().mimeType}
                </Text>
              </View>
              <Button
                testID={`remove-image-${index()}`}
                accessibilityLabel={`Remove attached image ${index() + 1}`}
                disabled={Boolean(props.disabled)}
                class="px-1.5 py-0.5 rounded bg-secondary border border-border active:opacity-80 disabled:opacity-40"
                onPress={() => props.onRemoveImage(index())}
              >
                <Text class="text-secondary-foreground font-medium" style={{ fontSize: 11 }}>
                  x
                </Text>
              </Button>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}
