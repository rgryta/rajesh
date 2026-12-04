import argparse
import tempfile
from pathlib import Path

import onnx
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer
from onnxruntime.transformers.float16 import DEFAULT_OP_BLOCK_LIST, convert_float_to_float16
from onnxruntime.transformers.onnx_model import OnnxModel


def export(source, output):
    if output.exists() or output.with_name(output.name + '.weights').exists():
        raise FileExistsError(output)
    graph = onnx.load(source)
    sensitive_ops = ['ReduceMean', 'Sqrt', 'Softmax', 'Cos', 'Sin', 'Exp', 'Reciprocal', 'Pow', 'Less', 'GreaterOrEqual']
    state_update = ['/Mul_2', '/Mul_3', '/Sub', '/Mul_4', '/Add_2', '/Mul_5']
    half = convert_float_to_float16(graph, keep_io_types=True, op_block_list=list(DEFAULT_OP_BLOCK_LIST) + sensitive_ops, node_block_list=state_update)
    nodes = {node.name: node for node in half.graph.node}
    nodes['/Add_2'].input[0] = 'state'
    nodes['/Mul_4'].input[0] = 'delta'
    OnnxModel(half).topological_sort()
    with tempfile.TemporaryDirectory() as directory:
        temporary = Path(directory) / 'generate.onnx'
        onnx.save_model(half, temporary, save_as_external_data=True, all_tensors_to_one_file=True, location='generate.onnx.weights', size_threshold=1024)
        quantizer = MatMulNBitsQuantizer(onnx.load(temporary), bits=8, block_size=32, is_symmetric=True)
        quantizer.process()
        result = quantizer.model.model
    assert sum(node.op_type == 'MatMulNBits' for node in result.graph.node) == 132
    OnnxModel(result).topological_sort()
    output.parent.mkdir(parents=True, exist_ok=True)
    for tensor in result.graph.initializer:
        tensor.ClearField('external_data')
        tensor.data_location = onnx.TensorProto.DEFAULT
    onnx.save_model(result, output, save_as_external_data=True, all_tensors_to_one_file=True, location=output.name + '.weights', size_threshold=1024)
    onnx.checker.check_model(str(output))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    export(args.source, args.output)
