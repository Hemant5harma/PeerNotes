package app.peernotes.ink;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;

// Standalone device test. Compile with the ink module's InkPath.class,
// dex with the Kotlin standard library, and run with Android app_process.
public final class InkPathTest {
    private static final int[] PALETTE = { Color.rgb(32, 40, 57), Color.rgb(232, 181, 32) };

    private static Bitmap render(InkPath stroke) {
        Bitmap bitmap = Bitmap.createBitmap(256, 96, Bitmap.Config.ARGB_8888);
        Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
        pen.setStyle(Paint.Style.STROKE);
        pen.setStrokeCap(Paint.Cap.ROUND);
        pen.setStrokeJoin(Paint.Join.ROUND);
        // A pen can be used just after drawing with a marker.
        pen.setAlpha(90);
        stroke.paint(new Canvas(bitmap), pen, PALETTE);
        return bitmap;
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        InkPath active = new InkPath(0, 12, false);
        active.add(64, 192, 5);
        check(render(active).getPixel(16, 48) == PALETTE[0], "tap must be solid pen ink");
        active.add(384, 192, 5);
        Bitmap light = render(active);
        check(Color.alpha(light.getPixel(48, 52)) == 0, "light pressure must not paint a thick band");
        active.add(896, 192, 100);
        Bitmap moving = render(active);
        check(moving.getPixel(176, 54) == PALETTE[0], "firm pressure must widen the live line");
        check(moving.getPixel(48, 48) == PALETTE[0], "no pen tint or transparency");
        check(Color.alpha(moving.getPixel(48, 52)) == 0, "new pressure must not widen earlier ink");
        check(moving.sameAs(render(active)), "pen lift must not change the stroke");
        InkPath reopened = new InkPath(0, 12, false);
        reopened.add(64, 192, 5);
        reopened.add(384, 192, 5);
        reopened.add(896, 192, 100);
        check(moving.sameAs(render(reopened)), "replayed geometry must match the live pixels");

        InkPath marker = new InkPath(1, 12, true);
        marker.add(64, 192, 5);
        marker.add(384, 192, 5);
        marker.add(896, 192, 100);
        Bitmap highlighted = render(marker);
        check(Color.alpha(highlighted.getPixel(48, 48)) == 90, "marker stays translucent");
        check(highlighted.getPixel(48, 52) == highlighted.getPixel(176, 52), "marker width stays fixed");
        System.out.println("PASS tap, live pressure, pen lift, replay and highlighter");
    }
}
