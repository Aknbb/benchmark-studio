import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.Font;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.Path2D;
import java.awt.image.BufferedImage;

interface ConveyorDrawing {
    void paint(Graphics2D graphics, double seconds);

    static ConveyorDrawing create(ParcelScene scene, int width, int height, BufferedImage[] markers) {
        if (scene.view.equals("handling") || scene.view.equals("sorting")) {
            return new WarehouseDrawing(scene, width, height, markers);
        }
        return new MonitorDrawing(scene, width, height);
    }
}

/** Top-down operations console for the routing overlay. */
final class MonitorDrawing implements ConveyorDrawing {
    private static final int BELT_START = 99;
    private static final int BELT_END = 827;
    private static final int FIRST_LANE = 157;
    private static final int LAST_LANE = 482;
    private static final int ROUTE_GATE = 893;
    private static final Color BACKGROUND = new Color(0x101719);
    private static final Color BORDER = new Color(0x2C3A3C);
    private static final Color TEXT = new Color(0xECF1E9);
    private static final Color MUTED = new Color(0x96A9A5);
    private static final Color DARK = new Color(0x132425);
    private static final Color TRACK = new Color(0x273938);
    private static final Color MINT = new Color(0x9BDCC0);
    private static final Color[] PARCEL_COLORS = {
        new Color(0xEEB971), new Color(0xF4D998), new Color(0x9BDCC0), new Color(0x6DACB4),
        new Color(0xDB8B6F), new Color(0xE6D3C1), new Color(0xBCB5E4), new Color(0x83B1A1)
    };
    private static final Font TITLE = new Font("SansSerif", Font.BOLD, 36);
    private static final Font LABEL = new Font("SansSerif", Font.PLAIN, 13);
    private static final Font SMALL = new Font("Monospaced", Font.PLAIN, 11);
    private static final Font NUMBER = new Font("Monospaced", Font.BOLD, 21);
    private static final BasicStroke ROUTE_EDGE = new BasicStroke(4, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND);
    private static final BasicStroke ROUTE_LINE = new BasicStroke(1.3f);

    private final ParcelScene scene;
    private final boolean routing;
    private final BufferedImage floor;
    private final int beltHeight;
    private final int parcelHeight;
    private final int parcelWidth;
    private final int[] centers;
    private final Path2D.Float[] routes;
    private final double[] phase;
    private final Color[][] skins;
    private final Path2D.Float face = new Path2D.Float();

    MonitorDrawing(ParcelScene scene, int width, int height) {
        this.scene = scene;
        routing = scene.view.equals("routing");
        centers = new int[scene.lanes];
        int spacing = (LAST_LANE - FIRST_LANE) / Math.max(1, scene.lanes - 1);
        beltHeight = Math.min(31, spacing - 5);
        parcelHeight = Math.max(3, beltHeight / 5);
        parcelWidth = parcelHeight + 6;
        routes = new Path2D.Float[scene.lanes];
        for (int lane = 0; lane < scene.lanes; lane++) {
            centers[lane] = FIRST_LANE + lane * spacing;
            int end = destination(lane);
            var route = new Path2D.Float();
            route.moveTo(BELT_END - 45, centers[lane]);
            route.curveTo(BELT_END + 13, centers[lane], ROUTE_GATE - 38, end, ROUTE_GATE, end);
            routes[lane] = route;
        }
        phase = new double[scene.parcelCount];
        for (int index = 0; index < phase.length; index++) phase[index] = scene.initialPhase(index);
        skins = new Color[PARCEL_COLORS.length][4];
        for (int index = 0; index < skins.length; index++) {
            Color color = PARCEL_COLORS[index];
            skins[index] = new Color[]{color, color.darker(), color.darker().darker(), blend(color, Color.WHITE, .38)};
        }
        floor = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        var graphics = floor.createGraphics();
        try { drawFloor(graphics, width, height); }
        finally { graphics.dispose(); }
    }

    @Override public void paint(Graphics2D graphics, double seconds) {
        graphics.drawImage(floor, 0, 0, null);
        if (routing) drawRouting(graphics, seconds);
        drawParcels(graphics, seconds * scene.speed);
        drawScan(graphics, seconds);
    }

    private void drawFloor(Graphics2D graphics, int width, int height) {
        graphics.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        graphics.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
        graphics.setColor(BACKGROUND);
        graphics.fillRect(0, 0, width, height);
        graphics.setColor(DARK);
        graphics.fillRoundRect(24, 113, 912, 414, 18, 18);
        graphics.setColor(BORDER);
        graphics.drawRoundRect(24, 113, 912, 414, 18, 18);
        for (int x = 40; x < 921; x += 20) {
            for (int y = 131; y < 510; y += 20) graphics.fillRect(x, y, 1, 1);
        }
        text(graphics, SMALL, MINT, "PARCEL LAB  /  JAVA2D", 31, 27);
        text(graphics, TITLE, TEXT, "Conveyor Monitor", 28, 66);
        text(graphics, LABEL, MUTED, scene.name, 31, 92);
        metric(graphics, scene.parcelCount, "MOVING PARCELS", 668);
        metric(graphics, scene.lanes, "BELT LANES", 823);
        for (int lane = 0; lane < scene.lanes; lane++) {
            int y = centers[lane];
            int top = y - beltHeight / 2;
            int bottom = top + beltHeight;
            graphics.setColor(TRACK);
            graphics.fillRoundRect(BELT_START - 4, top, BELT_END - BELT_START + 8, beltHeight, 7, 7);
            graphics.setColor(DARK);
            graphics.drawLine(BELT_START, top + 2, BELT_END, top + 2);
            graphics.drawLine(BELT_START, bottom - 2, BELT_END, bottom - 2);
            for (int x = BELT_START + 8; x < BELT_END; x += 12) graphics.drawLine(x, top + 3, x - 3, bottom - 3);
            String number = DEFAULT_LANE_LABELS[lane];
            text(graphics, SMALL, MUTED, number, 47, y + 4);
            graphics.setColor(MINT);
            graphics.fillOval(77, y - 2, 4, 4);
            if (!routing) {
                graphics.setColor(TRACK);
                graphics.fillRoundRect(BELT_END + 17, top, 57, beltHeight, 5, 5);
                text(graphics, SMALL, MUTED, "OUT", BELT_END + 34, y + 4);
            }
        }
        text(graphics, LABEL, TEXT, routing ? "Routing paths" : "Sorting lanes", 31, 560);
        text(graphics, LABEL, MUTED, routing ? "Follow each lane to its dispatch gate." : "Color marks the parcel class.", 31, 581);
        for (int index = 0; index < PARCEL_COLORS.length; index++) {
            int x = 749 + 21 * index;
            graphics.setColor(PARCEL_COLORS[index]);
            graphics.fillRoundRect(x, 548, 12, 12, 3, 3);
        }
        text(graphics, SMALL, MUTED, "PARCEL CLASSES", 749, 581);
    }

    private static final String[] DEFAULT_LANE_LABELS = {
        "01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12",
        "13", "14", "15", "16", "17", "18", "19", "20", "21", "22", "23", "24"
    };

    private static void metric(Graphics2D graphics, int value, String label, int x) {
        text(graphics, NUMBER, TEXT, Integer.toString(value), x, 48);
        text(graphics, SMALL, MUTED, label, x, 69);
    }

    private void drawParcels(Graphics2D graphics, double movement) {
        boolean detailed = !scene.detail.equals("light");
        graphics.setRenderingHint(RenderingHints.KEY_ANTIALIASING,
                detailed ? RenderingHints.VALUE_ANTIALIAS_ON : RenderingHints.VALUE_ANTIALIAS_OFF);
        int beltLength = BELT_END - BELT_START - parcelWidth;
        for (int index = 0; index < phase.length; index++) {
            int lane = index % scene.lanes;
            double along = phase[index] + movement;
            along -= Math.floor(along);
            int x = BELT_START + (int) (along * beltLength);
            int track = (index / scene.lanes) % 3 - 1;
            int y = centers[lane] - parcelHeight + track * Math.max(1, beltHeight / 4);
            var skin = skins[(index + scene.seed) % skins.length];
            drawParcel(graphics, skin, x, y, detailed);
        }
    }

    private void drawParcel(Graphics2D graphics, Color[] skin, int x, int y, boolean detailed) {
        int right = x + parcelWidth;
        int bottom = y + parcelHeight;
        if (detailed) {
            graphics.setColor(skin[2]);
            graphics.fillRect(x + 1, bottom - 1, parcelWidth + 1, 3);
            graphics.setColor(skin[1]);
            face.reset();
            face.moveTo(right - 3, y + 1);
            face.lineTo(right, y - 2);
            face.lineTo(right, bottom - 1);
            face.lineTo(right - 3, bottom + 2);
            face.closePath();
            graphics.fill(face);
        }
        graphics.setColor(skin[0]);
        graphics.fillRoundRect(x, y, parcelWidth - 2, parcelHeight + 1, 2, 2);
        graphics.setColor(skin[3]);
        graphics.drawLine(x + 1, y, right - 4, y);
        if (detailed) {
            graphics.drawLine(x + 4, y + 1, x + 4, bottom - 1);
            graphics.setColor(skin[2]);
            graphics.fillRect(x + 7, y + 2, 2, 1);
        }
    }

    private void drawRouting(Graphics2D graphics, double seconds) {
        graphics.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        for (int lane = 0; lane < scene.lanes; lane++) {
            Color color = PARCEL_COLORS[lane % PARCEL_COLORS.length];
            int end = destination(lane);
            graphics.setStroke(ROUTE_EDGE);
            graphics.setColor(TRACK);
            graphics.draw(routes[lane]);
            graphics.setStroke(ROUTE_LINE);
            graphics.setColor(color);
            graphics.draw(routes[lane]);
            double pulse = (seconds * .8 + lane * .071) % 1;
            int x = (int) bezier(BELT_END - 45, BELT_END + 13, ROUTE_GATE - 38, ROUTE_GATE, pulse);
            int y = (int) bezier(centers[lane], centers[lane], end, end, pulse);
            graphics.fillOval(x - 2, y - 2, 5, 5);
        }
        for (int gate = 0; gate < 4; gate++) {
            int y = gateY(gate);
            graphics.setColor(TRACK);
            graphics.fillRoundRect(ROUTE_GATE - 3, y - 9, 34, 18, 5, 5);
            text(graphics, SMALL, TEXT, "G" + (gate + 1), ROUTE_GATE + 6, y + 4);
        }
    }

    private int destination(int lane) { return gateY((lane * 3 + scene.seed) % 4); }

    private static int gateY(int gate) { return 165 + gate * 100; }

    private void drawScan(Graphics2D graphics, double seconds) {
        int scanX = 338 + (int) (38 * Math.sin(seconds * .85));
        graphics.setColor(new Color(155, 220, 192, 45));
        graphics.fillRect(scanX - 2, FIRST_LANE - 20, 5, LAST_LANE - FIRST_LANE + 41);
        graphics.setColor(MINT);
        graphics.fillRect(scanX, FIRST_LANE - 24, 2, 5);
        graphics.fillRect(scanX, LAST_LANE + 20, 2, 5);
    }

    private static void text(Graphics2D graphics, Font font, Color color, String text, int x, int y) {
        graphics.setColor(color);
        graphics.setFont(font);
        graphics.drawString(text, x, y);
    }

    private static double bezier(int a, int b, int c, int d, double t) {
        double u = 1 - t;
        return a * u * u * u + 3 * b * u * u * t + 3 * c * u * t * t + d * t * t * t;
    }

    private static Color blend(Color a, Color b, double weight) {
        return new Color((int) (a.getRed() * (1 - weight) + b.getRed() * weight),
                (int) (a.getGreen() * (1 - weight) + b.getGreen() * weight),
                (int) (a.getBlue() * (1 - weight) + b.getBlue() * weight));
    }
}
