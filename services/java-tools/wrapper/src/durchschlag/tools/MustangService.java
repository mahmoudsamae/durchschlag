package durchschlag.tools;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import org.mustangproject.validator.ZUGFeRDValidator;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

/**
 * Mustang validation as a long-running service (ADR-0009). One warm JVM instead of a new JVM per validation.
 *
 * <p>POST /validate with a PDF or XML body returns JSON:
 * { valid, pdfaProfile, pdfaCompliant, xmlValid, findings: [{ id, level, text }] }.
 * GET /health returns 200. Internal only: no authentication, never published beyond 127.0.0.1 (security.md).
 *
 * <p>Limits: request body MAX_BYTES (413), a bounded pool of THREADS validations with a queue of QUEUE (503 when
 * full), TIMEOUT_SECONDS per validation (504). The invoice content is never logged.
 */
public final class MustangService {
  static final int MAX_BYTES = intEnv("MAX_BYTES", 20 * 1024 * 1024);
  static final int THREADS = intEnv("THREADS", 2);
  static final int QUEUE = intEnv("QUEUE", 8);
  static final int TIMEOUT_SECONDS = intEnv("TIMEOUT_SECONDS", 60);

  private static final Pattern RULE_ID = Pattern.compile("^\\[([A-Z][A-Z0-9-]+)\\]");
  private static final Pattern VERAPDF_FLAVOUR = Pattern.compile("flavour=([0-9][a-z])");
  private static final Pattern VERAPDF_COMPLIANT = Pattern.compile("isCompliant=(true|false)");

  private MustangService() {}

  public static void main(String[] args) throws IOException {
    int port = intEnv("PORT", 8082);
    ExecutorService validations =
        new ThreadPoolExecutor(
            THREADS, THREADS, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(QUEUE),
            new ThreadPoolExecutor.AbortPolicy());
    HttpServer server = HttpServer.create(new InetSocketAddress(port), 32);
    // Request threads only wait for the validation pool; a few more than the pool keeps 503s fast.
    server.setExecutor(Executors.newFixedThreadPool(THREADS + QUEUE + 2));
    server.createContext("/health", MustangService::health);
    server.createContext("/validate", exchange -> validate(exchange, validations));
    server.start();
    System.err.printf(
        "mustang-service listening on %d (threads=%d queue=%d maxBytes=%d timeout=%ds)%n",
        port, THREADS, QUEUE, MAX_BYTES, TIMEOUT_SECONDS);
  }

  private static void health(HttpExchange exchange) throws IOException {
    if (!"GET".equals(exchange.getRequestMethod())) {
      send(exchange, 405, "{\"error\":\"method not allowed\"}");
      return;
    }
    send(exchange, 200, "{\"status\":\"up\"}");
  }

  private static void validate(HttpExchange exchange, ExecutorService validations) throws IOException {
    long started = System.nanoTime();
    int status = 500;
    int size = -1;
    try {
      if (!"POST".equals(exchange.getRequestMethod())) {
        status = 405;
        send(exchange, status, "{\"error\":\"method not allowed\"}");
        return;
      }
      String declared = exchange.getRequestHeaders().getFirst("Content-Length");
      if (declared != null && parseLong(declared) > MAX_BYTES) {
        status = 413;
        send(exchange, status, "{\"error\":\"request too large\",\"maxBytes\":" + MAX_BYTES + "}");
        return;
      }
      byte[] body = readLimited(exchange.getRequestBody(), MAX_BYTES);
      if (body == null) {
        status = 413;
        exchange.getResponseHeaders().set("Connection", "close");
        send(exchange, status, "{\"error\":\"request too large\",\"maxBytes\":" + MAX_BYTES + "}");
        return;
      }
      size = body.length;
      String name = fileName(body);
      if (name == null) {
        status = 415;
        send(exchange, status, "{\"error\":\"expected a PDF or an XML document\"}");
        return;
      }
      Future<String> result;
      try {
        result = validations.submit(() -> toJson(new ZUGFeRDValidator().validate(body, name)));
      } catch (RejectedExecutionException busy) {
        status = 503;
        send(exchange, status, "{\"error\":\"busy, retry later\"}");
        return;
      }
      try {
        String json = result.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        status = 200;
        send(exchange, status, json);
      } catch (TimeoutException slow) {
        result.cancel(true);
        status = 504;
        send(exchange, status, "{\"error\":\"validation timed out\",\"timeoutSeconds\":" + TIMEOUT_SECONDS + "}");
      }
    } catch (Exception error) {
      status = 500;
      System.err.println("validation error: " + error.getClass().getName());
      send(exchange, status, "{\"error\":\"validation failed\"}");
    } finally {
      System.err.printf(
          "POST /validate status=%d bytes=%d ms=%d%n",
          status, size, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started));
      exchange.close();
    }
  }

  /**
   * Reads at most `limit` bytes; returns null if the body is larger. An oversized body is drained (discarded) up to
   * 4 x limit before the 413 goes out: a client that is still sending would otherwise block on a full TCP buffer
   * and never read the answer (chunked uploads carry no Content-Length to reject early).
   */
  static byte[] readLimited(InputStream in, int limit) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] buffer = new byte[64 * 1024];
    long total = 0;
    int read;
    while ((read = in.read(buffer)) != -1) {
      total += read;
      if (total > limit) {
        long drainLimit = 4L * limit;
        while (total < drainLimit && (read = in.read(buffer)) != -1) total += read;
        return null;
      }
      out.write(buffer, 0, read);
    }
    return out.toByteArray();
  }

  /** "invoice.pdf" for a PDF, "invoice.xml" for XML, null for anything else. Mustang uses the name to decide. */
  static String fileName(byte[] body) {
    if (body.length >= 5 && body[0] == '%' && body[1] == 'P' && body[2] == 'D' && body[3] == 'F' && body[4] == '-') {
      return "invoice.pdf";
    }
    int i = 0;
    if (body.length >= 3 && (body[0] & 0xFF) == 0xEF && (body[1] & 0xFF) == 0xBB && (body[2] & 0xFF) == 0xBF) i = 3;
    while (i < body.length && Character.isWhitespace(body[i])) i++;
    return i < body.length && body[i] == '<' ? "invoice.xml" : null;
  }

  /** Turns Mustang's XML report into the JSON contract. The report is parsed with DTDs and entities disabled. */
  static String toJson(String report) throws Exception {
    DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
    factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
    factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
    factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
    factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
    factory.setXIncludeAware(false);
    factory.setExpandEntityReferences(false);
    DocumentBuilder builder = factory.newDocumentBuilder();
    Document doc = builder.parse(new ByteArrayInputStream(report.getBytes(StandardCharsets.UTF_8)));
    Element root = doc.getDocumentElement();

    String overall = lastSummary(root);
    Element pdf = child(root, "pdf");
    Element xml = child(root, "xml");
    String pdfaProfile = null;
    Boolean pdfaCompliant = null;
    if (pdf != null) {
      NodeList reports = pdf.getElementsByTagName("validationReport");
      if (reports.getLength() > 0) {
        // Mustang 2.27 embeds veraPDF's XML report.
        Element r = (Element) reports.item(0);
        pdfaProfile = r.getAttribute("profileName");
        pdfaCompliant = "true".equals(r.getAttribute("isCompliant"));
      } else {
        // Mustang 2.26 writes one text line: "ValidationResult [flavour=3u, ..., isCompliant=true]".
        String text = directText(pdf);
        Matcher flavour = VERAPDF_FLAVOUR.matcher(text);
        Matcher compliant = VERAPDF_COMPLIANT.matcher(text);
        if (flavour.find()) pdfaProfile = "PDF/A-" + flavour.group(1);
        if (compliant.find()) pdfaCompliant = "true".equals(compliant.group(1));
      }
    }
    Boolean xmlValid = xml == null ? null : "valid".equals(lastSummary(xml));

    List<String> findings = new ArrayList<>();
    for (String level : new String[] {"error", "warning", "notice"}) {
      NodeList nodes = root.getElementsByTagName(level);
      for (int i = 0; i < nodes.getLength(); i++) {
        Element e = (Element) nodes.item(i);
        String text = e.getTextContent().replaceAll("\\s+", " ").trim();
        Matcher m = RULE_ID.matcher(text);
        String id = m.find() ? m.group(1) : "type-" + e.getAttribute("type");
        if (text.length() > 500) text = text.substring(0, 500);
        findings.add(
            "{\"id\":" + quote(id) + ",\"level\":" + quote(level) + ",\"text\":" + quote(text) + "}");
      }
    }

    return "{\"valid\":" + "valid".equals(overall)
        + ",\"pdfaProfile\":" + (pdfaProfile == null ? "null" : quote(pdfaProfile))
        + ",\"pdfaCompliant\":" + (pdfaCompliant == null ? "null" : pdfaCompliant)
        + ",\"xmlValid\":" + (xmlValid == null ? "null" : xmlValid)
        + ",\"findings\":[" + String.join(",", findings) + "]}";
  }

  private static Element child(Element parent, String name) {
    for (Node n = parent.getFirstChild(); n != null; n = n.getNextSibling()) {
      if (n instanceof Element e && name.equals(e.getTagName())) return e;
    }
    return null;
  }

  /** Text nodes that are direct children of the element (not the text of nested elements). */
  private static String directText(Element parent) {
    StringBuilder b = new StringBuilder();
    for (Node n = parent.getFirstChild(); n != null; n = n.getNextSibling()) {
      if (n.getNodeType() == Node.TEXT_NODE) b.append(n.getNodeValue());
    }
    return b.toString();
  }

  /** The status of the last direct <summary> child, i.e. the verdict of this section. */
  private static String lastSummary(Element parent) {
    String status = null;
    for (Node n = parent.getFirstChild(); n != null; n = n.getNextSibling()) {
      if (n instanceof Element e && "summary".equals(e.getTagName())) status = e.getAttribute("status");
    }
    return status;
  }

  static String quote(String s) {
    StringBuilder b = new StringBuilder("\"");
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      switch (c) {
        case '"' -> b.append("\\\"");
        case '\\' -> b.append("\\\\");
        case '\n' -> b.append("\\n");
        case '\r' -> b.append("\\r");
        case '\t' -> b.append("\\t");
        default -> {
          if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
          else b.append(c);
        }
      }
    }
    return b.append('"').toString();
  }

  private static void send(HttpExchange exchange, int status, String json) throws IOException {
    byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
    exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
    exchange.sendResponseHeaders(status, bytes.length);
    try (OutputStream out = exchange.getResponseBody()) {
      out.write(bytes);
    }
  }

  private static long parseLong(String s) {
    try {
      return Long.parseLong(s.trim());
    } catch (NumberFormatException e) {
      return Long.MAX_VALUE;
    }
  }

  private static int intEnv(String name, int fallback) {
    String v = System.getenv(name);
    if (v == null || v.isBlank()) return fallback;
    return Integer.parseInt(v.trim());
  }
}
