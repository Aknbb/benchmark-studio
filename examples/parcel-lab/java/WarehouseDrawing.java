import java.awt.Color;
import java.awt.GradientPaint;
import java.awt.Graphics2D;
import java.awt.Paint;
import java.awt.RenderingHints;
import java.awt.geom.Path2D;
import java.awt.image.BufferedImage;

/** Java2D projection of Parcel Sorter's orthographic warehouse for shared scenes. */
final class WarehouseDrawing implements ConveyorDrawing {
    private static final double PITCH = 2.25;
    private static final int PIN = 42;
    // The six carton tints after applying the cardboard and label colors.
    private static final Color[] CARTONS = {
        new Color(0xffb85c), new Color(0xf0a555), new Color(0xf4c87d),
        new Color(0x97ca97), new Color(0x83b38d), new Color(0xf5df9f)
    };
    private static final Color SIDE = new Color(0x183335);
    private static final Color END = new Color(0x11272b);
    private static final Color PAINT = new Color(0xe7b15a);
    private static final Color RAIL = new Color(0x709692);
    private static final Color RUBBER = new Color(0x14272a);
    private final ParcelScene scene;
    private final BufferedImage floor;
    private final BufferedImage[] markers;
    private final Path2D.Double face = new Path2D.Double();
    private final double length;
    private final double xx, xy, zx, zy, vertical;
    private final double[] phase, size, height, depth;
    private final Color[] lid, front, side;

    WarehouseDrawing(ParcelScene scene, int width, int pixelsHigh, BufferedImage[] markers) {
        this.scene = scene;
        this.markers = markers;
        int perLane = (scene.parcelCount + scene.lanes - 1) / scene.lanes;
        length = Math.max(26, perLane * .34);
        double depotWidth = scene.lanes * PITCH;
        // Project world axes onto the same right and down vectors as fitCamera in sorter.mjs.
        boolean handling = scene.view.equals("handling");
        double x = handling ? .19 : .53, y = handling ? 1 : .86, z = handling ? .78 : .75;
        double horizontal = Math.hypot(x, z), distance = Math.hypot(horizontal, y);
        double halfX = length / 2 + 4.5, halfZ = depotWidth / 2 + 3.5;
        double extentX = (halfX * z + halfZ * x) / horizontal;
        double extentY = ((halfX * x + halfZ * z) * y / horizontal + horizontal) / distance;
        double scale = Math.min(width / extentX, pixelsHigh / extentY) / (2 * 1.07);
        xx = scale * z / horizontal;
        zx = -scale * x / horizontal;
        xy = -zx * y / distance;
        zy = xx * y / distance;
        vertical = scale * horizontal / distance;

        phase = new double[scene.parcelCount];
        size = new double[phase.length];
        height = new double[phase.length];
        depth = new double[phase.length];
        lid = new Color[phase.length];
        front = new Color[phase.length];
        side = new Color[phase.length];
        for (int i = 0; i < phase.length; i++) {
            double variant = ((i * 13 + scene.seed) % 11) / 10.0;
            phase[i] = scene.initialPhase(i);
            size[i] = Math.min(1.15, length / perLane * .84) * (.66 + variant * .34);
            height[i] = .25 + variant * .39;
            depth[i] = .54 + variant * .46;
            lid[i] = CARTONS[(i * 5 + scene.seed) % CARTONS.length];
            front[i] = lid[i].darker();
            side[i] = front[i].darker();
        }
        floor = new BufferedImage(width, pixelsHigh, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = floor.createGraphics();
        try { drawFloor(g, depotWidth); }
        finally { g.dispose(); }
    }

    private double screenX(double x, double z) { return floor.getWidth() * .5 + x * xx + z * zx; }
    private double screenY(double x, double y, double z) { return floor.getHeight() * .5 + x * xy + z * zy - y * vertical; }
    private double laneZ(int lane) { return (lane - (scene.lanes - 1) * .5) * PITCH; }

    private void quad(Graphics2D g, Paint paint, double x, double y, double ax, double ay, double bx, double by) {
        face.reset();
        face.moveTo(x, y);
        face.lineTo(x + ax, y + ay);
        face.lineTo(x + ax + bx, y + ay + by);
        face.lineTo(x + bx, y + by);
        face.closePath();
        g.setPaint(paint);
        g.fill(face);
    }

    private void box(Graphics2D g, double x, double top, double z, double w, double h, double d,
                     Paint roof, Color front, Color side) {
        double left = screenX(x - w / 2, z - d / 2);
        double back = screenY(x - w / 2, top, z - d / 2);
        quad(g, side, left + w * xx, back + w * xy, d * zx, d * zy, 0, h * vertical);
        quad(g, front, left + d * zx, back + d * zy, w * xx, w * xy, 0, h * vertical);
        quad(g, roof, left, back, w * xx, w * xy, d * zx, d * zy);
    }

    private void drawFloor(Graphics2D g, double width) {
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g.setColor(new Color(scene.detail.equals("light") ? 0x15242a : 0x07141c));
        g.fillRect(0, 0, floor.getWidth(), floor.getHeight());
        Paint concrete = new GradientPaint(0, 150, new Color(0x37433c), floor.getWidth(), 400, new Color(0x284753));
        box(g, 0, -.03, 0, length + 9, .5, width + 7, concrete, new Color(0x101e21), new Color(0x0a171b));
        for (int sign : new int[]{-1, 1}) {
            box(g, 0, .0075, sign * (width / 2 + 2.3), length + 5, .035, .05, PAINT, PAINT, PAINT);
            box(g, sign * (length / 2 + 2.5), .0075, 0, .05, .035, width + 4.6, PAINT, PAINT, PAINT);
        }
        Paint panel = new GradientPaint(0, 0, new Color(0x397262), floor.getWidth(), 0, new Color(0x53979c));
        for (int lane = 0; lane < scene.lanes; lane++) {
            double z = laneZ(lane);
            box(g, 0, .46, z, length + .24, .42, 1.52, panel, SIDE, END);
            box(g, 0, .57, z, length, .12, 1.28, RUBBER, SIDE, END);
            for (int sign : new int[]{-1, 1}) {
                box(g, 0, .64, z + sign * .73, length + .26, .14, .12, RAIL, SIDE, END);
                box(g, sign * (length / 2 + .32), .62, z, .47, .12, 1.3, PAINT, SIDE, END);
                box(g, sign * (length / 2 + 1.14), .5, z, 1.13, .46, 1.52, panel, SIDE, END);
            }
        }
    }

    @Override public void paint(Graphics2D g, double seconds) {
        g.drawImage(floor, 0, 0, null);
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        double movement = seconds * scene.speed;
        for (int lane = 0; lane < scene.lanes; lane++) {
            double z = laneZ(lane);
            for (int i = lane; i < phase.length; i += scene.lanes) {
                double x = ((phase[i] + movement) % 1 - .5) * length;
                box(g, x, .57 + height[i], z, size[i], height[i], depth[i], lid[i], front[i], side[i]);
            }
        }
        if (markers.length == 0) return;
        // Draw the camera-facing pins last, with their tips at the carton lids.
        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
        for (int first = 0, group = 0; first < phase.length; first += scene.lanes * 6, group++) {
            for (int lane = 0; lane < scene.lanes && first + lane < phase.length; lane++) {
                int i = first + lane;
                double x = ((phase[i] + movement) % 1 - .5) * length;
                double z = laneZ(lane);
                int left = (int) Math.round(screenX(x, z)) - PIN / 2;
                int top = (int) Math.round(screenY(x, .57 + height[i], z)) - PIN;
                g.drawImage(markers[(lane + group) % markers.length], left, top, PIN, PIN, null);
            }
        }
    }
}
